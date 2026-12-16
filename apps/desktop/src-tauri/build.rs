fn main() {
    #[cfg(target_os = "macos")]
    {
        swift_rs::SwiftLinker::new("13.0")
            .with_package("TalosNative", "./swift")
            .link();
        build_mediaremote();
    }
    tauri_build::build()
}

/// native/talos-mr.m → mediaremote/talos-mr.dylib, shipped as a resource and loaded into /usr/bin/perl
/// at run time (see the file header for why).
#[cfg(target_os = "macos")]
fn build_mediaremote() {
    use std::process::Command;
    println!("cargo:rerun-if-changed=native/talos-mr.m");
    std::fs::create_dir_all("mediaremote").expect("mediaremote/");
    let out = "mediaremote/talos-mr.dylib";
    let ok = Command::new("clang")
        .args(["-dynamiclib", "-fobjc-arc", "-O2", "-mmacosx-version-min=13.0", "-arch", "arm64", "-arch", "x86_64", "-framework", "Foundation", "native/talos-mr.m", "-o", out])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ok { panic!("falhou ao compilar native/talos-mr.m"); }
    let _ = Command::new("codesign").args(["-s", "-", "-f", out]).status();
}
