//! AppKit glue: thin wrappers over the Swift functions in swift/Sources/TalosNative.
use std::ffi::{c_char, c_void, CStr, CString};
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
    fn talos_set_callback(cb: extern "C" fn(*const c_char, *const c_char));
    fn talos_titlebar_double_click(window: *mut c_void);
    fn talos_traffic_lights_frame(window: *mut c_void, out: *mut f64);
    fn talos_style_ext_window(window: *mut c_void, kind: isize);
    fn talos_notch_info(out: *mut f64);
    fn talos_island_frame(window: *mut c_void, w: f64, h: f64);
    fn talos_track_hover(window: *mut c_void, label: *const c_char, on: bool);
    fn talos_volume_observe(on: bool);
    fn talos_clack_configure(json: *const c_char);
    fn talos_clack_preview(preset: *const c_char);
    fn talos_clack_stats() -> *mut c_char;
    fn talos_ax_trusted(prompt: bool) -> bool;
    fn talos_free(p: *mut c_char);
    fn talos_music_state() -> *mut c_char;
    fn talos_music_artwork() -> *mut c_char;
    fn talos_music_command(cmd: *const c_char, arg: f64);
    fn talos_music_observe(on: bool);
    fn talos_screen_list() -> *mut c_char;
    fn talos_screen_start(id: u32) -> *mut c_char;
    fn talos_screen_stop() -> *mut c_char;
    fn talos_mic_list() -> *mut c_char;
    fn talos_mic_start(id: *const c_char, system: bool) -> *mut c_char;
    fn talos_mic_system_note() -> *mut c_char;
    fn talos_screen_recordings() -> *mut c_char;
    fn talos_screen_thumb(path: *const c_char) -> *mut c_char;
    fn talos_screen_reveal(path: *const c_char);
    fn talos_screen_trash(path: *const c_char) -> bool;
    fn talos_mic_pause(on: bool);
    fn talos_mic_level() -> f32;
    fn talos_mic_current() -> *mut c_char;
    fn talos_keep_mac_mic(on: bool);
    fn talos_mic_stop(keep: bool) -> *mut c_char;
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

// ── extensions & window chrome (swift/Sources/TalosNative/Extensions.swift) ──

/// Takes ownership of a strdup'ed C string coming back from Swift.
fn owned(p: *mut c_char) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
    unsafe { talos_free(p) };
    s
}

pub fn set_callback(cb: extern "C" fn(*const c_char, *const c_char)) {
    unsafe { talos_set_callback(cb) }
}

pub fn titlebar_double_click(w: &WebviewWindow) {
    if let Some(p) = ns(w) {
        unsafe { talos_titlebar_double_click(p) }
    }
}

pub fn traffic_lights(w: &WebviewWindow) -> [f64; 4] {
    let mut out = [0f64; 4];
    if let Some(p) = ns(w) {
        unsafe { talos_traffic_lights_frame(p, out.as_mut_ptr()) }
    }
    out
}

pub fn style_ext(w: &WebviewWindow, kind: i64) {
    if let Some(p) = ns(w) {
        unsafe { talos_style_ext_window(p, kind as isize) }
    }
}

pub fn notch_info() -> [f64; 4] {
    let mut out = [0f64; 4];
    unsafe { talos_notch_info(out.as_mut_ptr()) };
    out
}

pub fn island_frame(w: &WebviewWindow, width: f64, height: f64) {
    if let Some(p) = ns(w) {
        unsafe { talos_island_frame(p, width, height) }
    }
}

pub fn track_hover(w: &WebviewWindow, on: bool) {
    if let Some(p) = ns(w) {
        let l = cs(w.label());
        unsafe { talos_track_hover(p, l.as_ptr(), on) }
    }
}

pub fn volume_observe(on: bool) {
    unsafe { talos_volume_observe(on) }
}

pub fn clack_configure(json: &str) {
    let j = cs(json);
    unsafe { talos_clack_configure(j.as_ptr()) }
}

pub fn clack_preview(preset: &str) {
    let p = cs(preset);
    unsafe { talos_clack_preview(p.as_ptr()) }
}

pub fn clack_stats() -> String {
    owned(unsafe { talos_clack_stats() })
}

pub fn ax_trusted(prompt: bool) -> bool {
    unsafe { talos_ax_trusted(prompt) }
}

pub fn music_state() -> String {
    owned(unsafe { talos_music_state() })
}

pub fn music_artwork() -> String {
    owned(unsafe { talos_music_artwork() })
}

pub fn music_command(cmd: &str, arg: f64) {
    let c = cs(cmd);
    unsafe { talos_music_command(c.as_ptr(), arg) }
}

pub fn music_observe(on: bool) {
    unsafe { talos_music_observe(on) }
}

pub fn screen_list() -> String {
    owned(unsafe { talos_screen_list() })
}

pub fn screen_start(id: u32) -> String {
    owned(unsafe { talos_screen_start(id) })
}

pub fn screen_stop() -> String {
    owned(unsafe { talos_screen_stop() })
}

pub fn mic_list() -> String {
    owned(unsafe { talos_mic_list() })
}

pub fn mic_start(id: &str, system: bool) -> String {
    let c = cs(id);
    owned(unsafe { talos_mic_start(c.as_ptr(), system) })
}

pub fn mic_system_note() -> String {
    owned(unsafe { talos_mic_system_note() })
}

pub fn screen_recordings() -> String {
    owned(unsafe { talos_screen_recordings() })
}

pub fn screen_thumb(path: &str) -> String {
    let c = cs(path);
    owned(unsafe { talos_screen_thumb(c.as_ptr()) })
}

pub fn screen_reveal(path: &str) {
    let c = cs(path);
    unsafe { talos_screen_reveal(c.as_ptr()) }
}

pub fn screen_trash(path: &str) -> bool {
    let c = cs(path);
    unsafe { talos_screen_trash(c.as_ptr()) }
}

pub fn mic_pause(on: bool) {
    unsafe { talos_mic_pause(on) }
}

pub fn mic_level() -> f32 {
    unsafe { talos_mic_level() }
}

pub fn keep_mac_mic(on: bool) {
    unsafe { talos_keep_mac_mic(on) }
}

pub fn mic_current() -> String {
    owned(unsafe { talos_mic_current() })
}

pub fn mic_stop(keep: bool) -> String {
    owned(unsafe { talos_mic_stop(keep) })
}
