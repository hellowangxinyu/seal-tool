use std::path::PathBuf;

fn main() {
    // 本机限制：windres 在中文路径下读图标会报 "Invalid argument"，
    // 所以把图标先复制到 ASCII 的 OUT_DIR 再交给资源编译器。
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let icon_src = PathBuf::from("icons/icon.ico");
    let icon_dst = out_dir.join("app-icon.ico");
    if icon_src.exists() {
        std::fs::copy(&icon_src, &icon_dst).expect("copy icon to OUT_DIR failed");
        println!("cargo:rerun-if-changed=icons/icon.ico");
    }

    // 关键：manifest 必须声明 Common Controls v6 依赖。
    // 缺少它时加载器会绑定 System32\comctl32.dll（v5，无 TaskDialogIndirect 导出），
    // 而 GUI 依赖库导入了该函数，进程启动即 0xC0000139（找不到入口点），窗口都出不来。
    let manifest = r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0" xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <asmv3:application>
    <asmv3:windowsSettings xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">
      <longPathAware>true</longPathAware>
    </asmv3:windowsSettings>
  </asmv3:application>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v2">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
</assembly>
"#;

    let mut win = tauri_build::WindowsAttributes::new().app_manifest(manifest);
    if icon_dst.exists() {
        win = win.window_icon_path(icon_dst);
    }

    let attrs = tauri_build::Attributes::new().windows_attributes(win);
    tauri_build::try_build(attrs).expect("tauri-build failed");
}
