fn main() {
    println!("cargo:rerun-if-env-changed=GITHUB_APP_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=GITHUB_APP_SLUG");
    let windows = tauri_build::WindowsAttributes::new()
        .append_rc_content(include_str!("installer/shell-new.rc"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("build QuickNote desktop resources");
}
