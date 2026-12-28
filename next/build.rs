fn main() -> std::io::Result<()> {
    println!("cargo:rerun-if-changed=../assets/coskin.ico");
    winresource::WindowsResource::new()
        .set_icon("../assets/coskin.ico")
        .set("ProductName", "CoSkin")
        .set("FileDescription", "CoSkin")
        .compile()
}
