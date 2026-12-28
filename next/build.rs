fn main() -> std::io::Result<()> {
    // Let users without the optional Windows media components run the editor.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-lib=delayimp");
        println!("cargo:rustc-link-arg=/DELAYLOAD:d3d11.dll");
        println!("cargo:rustc-link-arg=/DELAYLOAD:mfplat.dll");
        println!("cargo:rustc-link-arg=/DELAYLOAD:mfreadwrite.dll");
    }
    println!("cargo:rerun-if-changed=../assets/coskin.ico");
    winresource::WindowsResource::new()
        .set_icon("../assets/coskin.ico")
        .set("ProductName", "CoSkin")
        .set("FileDescription", "CoSkin")
        .compile()
}
