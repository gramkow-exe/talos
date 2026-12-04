//! AppKit glue: thin wrappers over the Swift functions in swift/Sources/TalosNative.
use std::ffi::{c_void, CString};
use tauri::WebviewWindow;

extern "C" {
    fn talos_install_backdrop(window: *mut c_void, style: isize, radius: f64);
    fn talos_position_traffic_lights(window: *mut c_void, x: f64, y: f64);
    fn talos_haptic(kind: isize);
    fn talos_accent_color() -> isize;
    fn talos_quick_look(path: *const i8);
    fn talos_share(window: *mut c_void, text: *const i8, path: *const i8);
    fn talos_authenticate(reason: *const i8) -> bool;
    fn talos_dock_badge(label: *const i8);
    fn talos_make_panel(window: *mut c_void);
    fn talos_show_panel(window: *mut c_void);
}

/// Traffic lights sit inside the sidebar card, aligned with its padding.
const TRAFFIC_X: f64 = 22.0;
const TRAFFIC_Y: f64 = 22.0;

fn ns(w: &WebviewWindow) -> Option<*mut c_void> {
    w.ns_window().ok()
}
fn cs(s: &str) -> CString {
    CString::new(s.replace('\0', "")).unwrap_or_default()
}

pub fn style_main(w: &WebviewWindow) {
    let w2 = w.clone();
    let _ = w.run_on_main_thread(move || {
        if let Some(p) = ns(&w2) {
            // Liquid Glass on macOS 26, dark sidebar vibrancy before that.
            unsafe { talos_install_backdrop(p, 2, 0.0) };
            unsafe { talos_position_traffic_lights(p, TRAFFIC_X, TRAFFIC_Y) };
        }
    });
}

pub fn position_traffic_lights(w: &WebviewWindow) {
    let w2 = w.clone();
    let _ = w.run_on_main_thread(move || {
        if let Some(p) = ns(&w2) {
            unsafe { talos_position_traffic_lights(p, TRAFFIC_X, TRAFFIC_Y) };
        }
    });
}

pub fn style_panel(w: &WebviewWindow) {
    let w2 = w.clone();
    let _ = w.run_on_main_thread(move || {
        if let Some(p) = ns(&w2) {
            unsafe {
                talos_make_panel(p);
                talos_install_backdrop(p, 1, 18.0);
            }
        }
    });
}

pub fn style_popover(w: &WebviewWindow) {
    let w2 = w.clone();
    let _ = w.run_on_main_thread(move || {
        if let Some(p) = ns(&w2) {
            unsafe {
                talos_make_panel(p);
                talos_install_backdrop(p, 1, 14.0);
            }
        }
    });
}

pub fn show_panel(w: &WebviewWindow) {
    if let Some(p) = ns(w) {
        unsafe { talos_show_panel(p) };
    }
}

pub fn haptic(kind: i64) {
    unsafe { talos_haptic(kind as isize) }
}

pub fn accent_color() -> String {
    format!("#{:06X}", unsafe { talos_accent_color() } & 0xFFFFFF)
}

pub fn quick_look(path: &str) {
    let p = cs(path);
    unsafe { talos_quick_look(p.as_ptr()) }
}

pub fn share(w: &WebviewWindow, text: &str, path: &str) {
    if let Some(p) = ns(w) {
        let (t, f) = (cs(text), cs(path));
        unsafe { talos_share(p, t.as_ptr(), f.as_ptr()) }
    }
}

pub fn authenticate(reason: &str) -> bool {
    let r = cs(reason);
    unsafe { talos_authenticate(r.as_ptr()) }
}

pub fn dock_badge(label: &str) {
    let l = cs(label);
    unsafe { talos_dock_badge(l.as_ptr()) }
}
