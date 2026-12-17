using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace CoSkin;

/// <summary>
/// In-process Authenticode check (WinVerifyTrust plus the verified signer's
/// name). Starting Windows PowerShell twice for this cost about 2.5 s on every
/// attach. A file that does not pass here is not rejected: the caller falls
/// back to the PowerShell check, so this path can only make a valid result
/// faster, never accept something the old check would refuse.
/// The file is opened once, shut to writers and deleters while it is checked,
/// and verified through that handle; a cached result is reused only for the
/// same file (volume serial number and file index, read from the handle) with
/// the same size and times, including the change time no caller can set back.
/// </summary>
internal static class AuthenticodeVerifier
{
    internal sealed record FileIdentity(uint Volume, ulong Index, long Length, long Created, long Written, long Changed);
    private sealed record Verdict(FileIdentity Identity, string Publisher);
    private static readonly ConcurrentDictionary<string, Verdict> Verified = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>The verified signer's simple name, or null when this path cannot decide.</summary>
    internal static string? VerifiedPublisher(string path)
    {
        try
        {
            var full = Path.GetFullPath(path);
            var info = new FileInfo(full);
            if (!info.Exists || info.Attributes.HasFlag(FileAttributes.ReparsePoint)) return null;
            using var file = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.Read, 1, FileOptions.None);
            var identity = Identity(file.SafeFileHandle);
            if (identity is null) return null;
            if (Verified.TryGetValue(full, out var cached) && cached.Identity == identity)
                return cached.Publisher;
            var publisher = Verify(full, file.SafeFileHandle);
            // Cached only when nothing about the file moved while it was checked.
            if (publisher is not null && Identity(file.SafeFileHandle) == identity)
                Verified[full] = new Verdict(identity, publisher);
            return publisher;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ExternalException or EntryPointNotFoundException or DllNotFoundException)
        {
            DiagnosticLog.Record("authenticode-fast-path", error);
            return null;
        }
    }

    /// <summary>The identity of the open file, or null when Windows cannot tell it.</summary>
    internal static FileIdentity? Identity(SafeFileHandle handle)
    {
        if (!GetFileInformationByHandle(handle, out var information)) return null;
        if (!GetFileInformationByHandleEx(handle, 0 /* FileBasicInfo */, out var basic, (uint)Marshal.SizeOf<FileBasicInfo>())) return null;
        return new FileIdentity(information.VolumeSerialNumber, (ulong)information.FileIndexHigh << 32 | information.FileIndexLow,
            (long)((ulong)information.FileSizeHigh << 32 | information.FileSizeLow), basic.CreationTime, basic.LastWriteTime, basic.ChangeTime);
    }

    private static string? Verify(string path, SafeFileHandle handle)
    {
        var added = false;
        handle.DangerousAddRef(ref added);
        try { return Verify(path, handle.DangerousGetHandle()); }
        finally { if (added) handle.DangerousRelease(); }
    }

    private static string? Verify(string path, IntPtr handle)
    {
        var fileInfo = new WinTrustFileInfo { cbStruct = (uint)Marshal.SizeOf<WinTrustFileInfo>(), pcwszFilePath = path, hFile = handle };
        var filePointer = Marshal.AllocHGlobal(Marshal.SizeOf<WinTrustFileInfo>());
        var dataPointer = Marshal.AllocHGlobal(Marshal.SizeOf<WinTrustData>());
        var action = GenericVerifyV2;
        try
        {
            Marshal.StructureToPtr(fileInfo, filePointer, false);
            var data = new WinTrustData
            {
                cbStruct = (uint)Marshal.SizeOf<WinTrustData>(),
                dwUIChoice = 2, // WTD_UI_NONE
                fdwRevocationChecks = 0, // WTD_REVOKE_NONE
                dwUnionChoice = 1, // WTD_CHOICE_FILE
                pFile = filePointer,
                dwStateAction = 1, // WTD_STATEACTION_VERIFY
                dwProvFlags = 0x1000, // WTD_CACHE_ONLY_URL_RETRIEVAL: never block on the network
            };
            Marshal.StructureToPtr(data, dataPointer, false);
            var result = WinVerifyTrust(new IntPtr(-1), ref action, dataPointer);
            try
            {
                if (result != 0) return null;
                var state = Marshal.PtrToStructure<WinTrustData>(dataPointer).hWVTStateData;
                var provider = WTHelperProvDataFromStateData(state);
                if (provider == IntPtr.Zero) return null;
                var signer = WTHelperGetProvSignerFromChain(provider, 0, false, 0);
                if (signer == IntPtr.Zero) return null;
                var chain = Marshal.PtrToStructure<CryptProviderSigner>(signer);
                if (chain.csCertChain == 0 || chain.pasCertChain == IntPtr.Zero) return null;
                var leaf = Marshal.PtrToStructure<CryptProviderCert>(chain.pasCertChain).pCert;
                if (leaf == IntPtr.Zero) return null;
                var name = new char[512];
                var length = CertGetNameStringW(leaf, 4 /* CERT_NAME_SIMPLE_DISPLAY_TYPE */, 0, IntPtr.Zero, name, (uint)name.Length);
                return length > 1 ? new string(name, 0, (int)length - 1) : null;
            }
            finally
            {
                var close = Marshal.PtrToStructure<WinTrustData>(dataPointer);
                close.dwStateAction = 2; // WTD_STATEACTION_CLOSE
                Marshal.StructureToPtr(close, dataPointer, true);
                WinVerifyTrust(new IntPtr(-1), ref action, dataPointer);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(dataPointer);
            Marshal.FreeHGlobal(filePointer);
        }
    }

    private static readonly Guid GenericVerifyV2 = new("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WinTrustFileInfo
    {
        public uint cbStruct;
        [MarshalAs(UnmanagedType.LPWStr)] public string pcwszFilePath;
        public IntPtr hFile;
        public IntPtr pgKnownSubject;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WinTrustData
    {
        public uint cbStruct;
        public IntPtr pPolicyCallbackData;
        public IntPtr pSIPClientData;
        public uint dwUIChoice;
        public uint fdwRevocationChecks;
        public uint dwUnionChoice;
        public IntPtr pFile;
        public uint dwStateAction;
        public IntPtr hWVTStateData;
        public IntPtr pwszURLReference;
        public uint dwProvFlags;
        public uint dwUIContext;
        public IntPtr pSignatureSettings;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CryptProviderSigner
    {
        public uint cbStruct;
        // FILETIME is two DWORDs (4-byte aligned); a long here would shift every field after it.
        public uint sftVerifyAsOfLow;
        public uint sftVerifyAsOfHigh;
        public uint csCertChain;
        public IntPtr pasCertChain;
        public uint dwSignerType;
        public IntPtr psSigner;
        public uint dwError;
        public uint csCounterSigners;
        public IntPtr pCounterSigners;
        public IntPtr pChainContext;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct CryptProviderCert
    {
        public uint cbStruct;
        public IntPtr pCert;
    }

    // FILETIME is two DWORDs (4-byte aligned): pack to 4 so the 64-bit fields do not shift.
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct ByHandleFileInformation
    {
        public uint FileAttributes;
        public long CreationTime;
        public long LastAccessTime;
        public long LastWriteTime;
        public uint VolumeSerialNumber;
        public uint FileSizeHigh;
        public uint FileSizeLow;
        public uint NumberOfLinks;
        public uint FileIndexHigh;
        public uint FileIndexLow;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileBasicInfo
    {
        public long CreationTime;
        public long LastAccessTime;
        public long LastWriteTime;
        public long ChangeTime;
        public uint FileAttributes;
    }

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out ByHandleFileInformation information);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int informationClass, out FileBasicInfo information, uint size);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern int WinVerifyTrust(IntPtr hwnd, ref Guid action, IntPtr data);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperProvDataFromStateData(IntPtr stateData);

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr providerData, uint signerIndex, [MarshalAs(UnmanagedType.Bool)] bool counterSigner, uint counterSignerIndex);

    [DllImport("crypt32.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern uint CertGetNameStringW(IntPtr certificate, uint type, uint flags, IntPtr typeParameter, [Out] char[] name, uint length);
}
