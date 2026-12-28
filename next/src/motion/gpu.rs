// A decoder may queue many full-size pictures. Locking their IMFMediaBuffer
// objects separately can allocate one CPU copy for every queued frame. Keep
// one D3D11 staging texture and read only the output frames selected by pace.
use super::Frame;
use std::sync::OnceLock;
use tiny_skia::Pixmap;
use windows::{
    Win32::{
        Foundation::{E_FAIL, HMODULE},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE, Direct3D11::*, Dxgi::Common::DXGI_FORMAT_NV12,
        },
        Media::MediaFoundation::*,
    },
    core::{Interface, Result, w},
};

#[derive(Default)]
pub(super) struct Readback {
    cache: Option<(ID3D11Device, ID3D11Texture2D, u32, u32)>,
}
impl Readback {
    pub(super) fn copy(&mut self, buffer: IMFDXGIBuffer, mut layout: Frame) -> Result<Pixmap> {
        unsafe {
            let mut raw = std::ptr::null_mut();
            buffer.GetResource(&ID3D11Texture2D::IID, &mut raw)?;
            if raw.is_null() {
                return Err(E_FAIL.into());
            }
            // GetResource returned one owned reference for this IID.
            let surface = ID3D11Texture2D::from_raw(raw);
            let plane = buffer.GetSubresourceIndex()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            surface.GetDesc(&mut desc);
            let (w, h) = (desc.Width, desc.Height);
            if desc.Format != DXGI_FORMAT_NV12
                || desc.MipLevels != 1
                || desc.SampleDesc.Count != 1
                || plane >= desc.ArraySize
                || w > 8192
                || h > 8192
                || w % 2 != 0
                || h % 2 != 0
                || (w as usize) < layout.x + layout.w
                || (h as usize) < layout.y + layout.h
            {
                return Err(E_FAIL.into());
            }
            let device = surface.GetDevice()?;
            if self
                .cache
                .as_ref()
                .is_none_or(|(d, _, x, y)| *d != device || (*x, *y) != (w, h))
            {
                desc.ArraySize = 1;
                desc.Usage = D3D11_USAGE_STAGING;
                desc.BindFlags = 0;
                desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
                desc.MiscFlags = 0;
                let mut out = None;
                device.CreateTexture2D(&desc, None, Some(&mut out))?;
                self.cache = Some((device.clone(), out.ok_or(E_FAIL)?, w, h));
            }
            let (_, stage, _, _) = self.cache.as_ref().ok_or(E_FAIL)?;
            let context = device.GetImmediateContext()?;
            context.CopySubresourceRegion(stage, 0, 0, 0, 0, &surface, plane, None);
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            context.Map(stage, 0, D3D11_MAP_READ, 0, Some(&mut m))?;
            layout.pitch = m.RowPitch as usize;
            layout.rows = h as usize;
            let bytes = layout.pitch * layout.rows * 3 / 2;
            // NV12 has one full-height plane followed by a half-height plane
            // with the same pitch. Never expose padding beyond that allocation.
            let result = if m.pData.is_null()
                || m.RowPitch < w
                || m.RowPitch > 16384
                || (m.DepthPitch != 0 && bytes > m.DepthPitch as usize)
            {
                Err(E_FAIL.into())
            } else {
                layout
                    .scale(std::slice::from_raw_parts(m.pData.cast(), bytes))
                    .map_err(|_| E_FAIL.into())
            };
            context.Unmap(stage, 0);
            result
        }
    }
}

// Ask Media Foundation to use a hardware video device for long playback.
// Non-DXVA codecs and the short preview remain usable without a GPU.
pub(super) fn graphics() -> windows::core::Result<IMFAttributes> {
    use windows_sys::Win32::System::LibraryLoader::{LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW};
    static READY: OnceLock<bool> = OnceLock::new();
    unsafe {
        if !READY.get_or_init(|| {
            !LoadLibraryExW(
                w!("d3d11.dll").0,
                std::ptr::null_mut(),
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            )
            .is_null()
        }) {
            return Err(E_FAIL.into());
        }
        let mut device = None;
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )?;
        let device = device.ok_or(E_FAIL)?;
        let guard = device.GetImmediateContext()?.cast::<ID3D11Multithread>()?;
        let _ = guard.SetMultithreadProtected(true);
        let (mut token, mut manager) = (0, None);
        MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
        let manager = manager.ok_or(E_FAIL)?;
        manager.ResetDevice(&device, token)?;
        let mut attrs = None;
        MFCreateAttributes(&mut attrs, 2)?;

        let attrs = attrs.ok_or(E_FAIL)?;
        attrs.SetUnknown(&MF_SOURCE_READER_D3D_MANAGER, &manager)?;
        attrs.SetUINT32(&MF_LOW_LATENCY, 1)?;
        Ok(attrs)
    }
}
