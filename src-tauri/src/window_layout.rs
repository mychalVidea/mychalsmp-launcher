#[cfg(target_os = "linux")]
use tauri::LogicalPosition;
#[cfg(not(target_os = "linux"))]
use tauri::{PhysicalPosition, PhysicalSize};
use tauri::{LogicalSize, Monitor, Runtime, WebviewWindow};

/// Canonical default launcher window logical dimensions (must match `tauri.conf.json`).
pub const DEFAULT_WINDOW_WIDTH: f64 = 1080.0;
pub const DEFAULT_WINDOW_HEIGHT: f64 = 700.0;

/// Canonical minimum launcher window logical dimensions (must match `tauri.conf.json`).
pub const MIN_WINDOW_WIDTH: f64 = 980.0;
pub const MIN_WINDOW_HEIGHT: f64 = 640.0;

/// Pure monitor geometry snapshot (physical pixels + DPI scale factor) for deterministic math & tests.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorMetrics {
    pub pos_x: i32,
    pub pos_y: i32,
    pub width: u32,
    pub height: u32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_width: u32,
    pub work_height: u32,
    pub scale_factor: f64,
}

impl MonitorMetrics {
    pub fn from_tauri_monitor(monitor: &Monitor) -> Self {
        let pos = monitor.position();
        let size = monitor.size();
        let work = monitor.work_area();
        Self {
            pos_x: pos.x,
            pos_y: pos.y,
            width: size.width,
            height: size.height,
            work_x: work.position.x,
            work_y: work.position.y,
            work_width: work.size.width,
            work_height: work.size.height,
            scale_factor: monitor.scale_factor(),
        }
    }

    pub fn full_rect(&self) -> (i32, i32, u32, u32) {
        (self.pos_x, self.pos_y, self.width, self.height)
    }

    fn effective_scale(&self) -> f64 {
        if self.scale_factor.is_finite() && self.scale_factor > 0.1 {
            self.scale_factor
        } else {
            1.0
        }
    }

    fn effective_work_area(&self) -> (i32, i32, u32, u32) {
        if self.work_width > 0 && self.work_height > 0 {
            (self.work_x, self.work_y, self.work_width, self.work_height)
        } else {
            (self.pos_x, self.pos_y, self.width, self.height)
        }
    }

    fn contains_physical_point(&self, x: f64, y: f64) -> bool {
        if !x.is_finite() || !y.is_finite() || self.width == 0 || self.height == 0 {
            return false;
        }
        let left = self.pos_x as f64;
        let top = self.pos_y as f64;
        let right = left + self.width as f64;
        let bottom = top + self.height as f64;
        x >= left && x < right && y >= top && y < bottom
    }

    fn distance_sq_to_point(&self, x: f64, y: f64) -> f64 {
        let left = self.pos_x as f64;
        let top = self.pos_y as f64;
        let right = left + self.width.saturating_sub(1) as f64;
        let bottom = top + self.height.saturating_sub(1) as f64;
        let cx = x.clamp(left, right);
        let cy = y.clamp(top, bottom);
        let dx = x - cx;
        let dy = y - cy;
        dx * dx + dy * dy
    }
}

/// Computed window size & centered position for a chosen monitor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WindowPlacement {
    pub logical_width: f64,
    pub logical_height: f64,
    pub min_logical_width: f64,
    pub min_logical_height: f64,
    pub physical_width: u32,
    pub physical_height: u32,
    pub physical_x: i32,
    pub physical_y: i32,
    pub logical_x: f64,
    pub logical_y: f64,
    pub scale_factor: f64,
}

/// Compute exact default window size (clamping ONLY if the target monitor's logical work area
/// is smaller than the canonical default) and centered coordinates inside the monitor's work area.
pub fn compute_window_placement(
    monitor: MonitorMetrics,
    default_width: f64,
    default_height: f64,
    min_width: f64,
    min_height: f64,
) -> WindowPlacement {
    let scale = monitor.effective_scale();
    let (work_x, work_y, work_w, work_h) = monitor.effective_work_area();

    let (logical_width, logical_height) = if work_w > 0 && work_h > 0 {
        let work_logical_w = (work_w as f64) / scale;
        let work_logical_h = (work_h as f64) / scale;
        let w = if work_logical_w >= default_width {
            default_width
        } else {
            work_logical_w.floor().max(1.0)
        };
        let h = if work_logical_h >= default_height {
            default_height
        } else {
            work_logical_h.floor().max(1.0)
        };
        (w, h)
    } else {
        (default_width, default_height)
    };

    let min_logical_width = min_width.min(logical_width).max(1.0);
    let min_logical_height = min_height.min(logical_height).max(1.0);

    let max_phys_w = work_w.max(1);
    let max_phys_h = work_h.max(1);
    let physical_width = if work_w > 0 {
        ((logical_width * scale).round() as u32).clamp(1, max_phys_w)
    } else {
        (logical_width * scale).round().max(1.0) as u32
    };
    let physical_height = if work_h > 0 {
        ((logical_height * scale).round() as u32).clamp(1, max_phys_h)
    } else {
        (logical_height * scale).round().max(1.0) as u32
    };

    let extra_w = (work_w as i64 - physical_width as i64).max(0);
    let extra_h = (work_h as i64 - physical_height as i64).max(0);
    let physical_x = (work_x as i64 + extra_w / 2) as i32;
    let physical_y = (work_y as i64 + extra_h / 2) as i32;

    let work_logical_x = (work_x as f64) / scale;
    let work_logical_y = (work_y as f64) / scale;
    let work_logical_w = (work_w as f64) / scale;
    let work_logical_h = (work_h as f64) / scale;
    let logical_x = work_logical_x + ((work_logical_w - logical_width).max(0.0) / 2.0).floor();
    let logical_y = work_logical_y + ((work_logical_h - logical_height).max(0.0) / 2.0).floor();

    WindowPlacement {
        logical_width,
        logical_height,
        min_logical_width,
        min_logical_height,
        physical_width,
        physical_height,
        physical_x,
        physical_y,
        logical_x,
        logical_y,
        scale_factor: scale,
    }
}

/// Select the target monitor index in priority order:
/// 1. OS-reported focused/foreground monitor rect (exact match or center-point containment)
/// 2. Monitor containing the cursor position (or nearest monitor if cursor sits on an edge)
/// 3. Window's current monitor
/// 4. System primary monitor
/// 5. First available monitor
pub fn select_target_monitor_index(
    monitors: &[MonitorMetrics],
    focused_monitor_rect: Option<(i32, i32, u32, u32)>,
    cursor_pos: Option<(f64, f64)>,
    current_idx: Option<usize>,
    primary_idx: Option<usize>,
) -> Option<usize> {
    if monitors.is_empty() {
        return None;
    }

    if let Some((fx, fy, fw, fh)) = focused_monitor_rect {
        if let Some(idx) = monitors.iter().position(|m| m.full_rect() == (fx, fy, fw, fh)) {
            return Some(idx);
        }
        if fw > 0 && fh > 0 {
            let center_x = fx as f64 + (fw as f64) * 0.5;
            let center_y = fy as f64 + (fh as f64) * 0.5;
            if let Some(idx) = monitors
                .iter()
                .position(|m| m.contains_physical_point(center_x, center_y))
            {
                return Some(idx);
            }
        }
    }

    if let Some((cx, cy)) = cursor_pos {
        if cx.is_finite() && cy.is_finite() {
            if let Some(idx) = monitors.iter().position(|m| m.contains_physical_point(cx, cy)) {
                return Some(idx);
            }
            // Cursor on monitor boundary / clamping fallback: choose nearest valid monitor.
            let nearest = monitors
                .iter()
                .enumerate()
                .filter(|(_, m)| m.width > 0 && m.height > 0)
                .min_by(|(_, a), (_, b)| {
                    a.distance_sq_to_point(cx, cy)
                        .total_cmp(&b.distance_sq_to_point(cx, cy))
                })
                .map(|(idx, _)| idx);
            if nearest.is_some() {
                return nearest;
            }
        }
    }

    if let Some(idx) = current_idx.filter(|&i| i < monitors.len()) {
        return Some(idx);
    }
    if let Some(idx) = primary_idx.filter(|&i| i < monitors.len()) {
        return Some(idx);
    }
    Some(0)
}

#[cfg(target_os = "linux")]
fn is_wayland_backend() -> bool {
    let gdk_backend = std::env::var("GDK_BACKEND").unwrap_or_default();
    if gdk_backend.eq_ignore_ascii_case("x11") {
        return false;
    }
    std::env::var_os("WAYLAND_DISPLAY")
        .filter(|v| !v.is_empty())
        .is_some()
        || std::env::var("XDG_SESSION_TYPE")
            .map(|v| v.eq_ignore_ascii_case("wayland"))
            .unwrap_or(false)
}

/// On Windows, query the physical rect `(x, y, width, height)` of the monitor hosting the user's
/// currently focused foreground window. Skips our own process, invisible/minimized windows, and
/// multi-monitor desktop shell hosts (`Progman`/`WorkerW`) so desktop shortcut launches fall back
/// to the exact cursor monitor (`GetCursorPos`).
#[cfg(target_os = "windows")]
fn detect_focused_monitor_rect_windows() -> Option<(i32, i32, u32, u32)> {
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
    };

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return None;
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == std::process::id() {
            return None;
        }

        let mut class_buf = [0u16; 128];
        let class_len = GetClassNameW(hwnd, class_buf.as_mut_ptr(), class_buf.len() as i32);
        if class_len > 0 {
            let class_name = String::from_utf16_lossy(&class_buf[..class_len as usize]);
            if class_name.eq_ignore_ascii_case("Progman")
                || class_name.eq_ignore_ascii_case("WorkerW")
            {
                return None;
            }
        }

        let hmonitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL);
        if hmonitor.is_null() {
            return None;
        }

        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hmonitor, &mut info) == 0 {
            return None;
        }

        let w = info.rcMonitor.right - info.rcMonitor.left;
        let h = info.rcMonitor.bottom - info.rcMonitor.top;
        if w <= 0 || h <= 0 {
            return None;
        }
        Some((info.rcMonitor.left, info.rcMonitor.top, w as u32, h as u32))
    }
}

#[cfg(not(target_os = "windows"))]
fn detect_focused_monitor_rect_windows() -> Option<(i32, i32, u32, u32)> {
    None
}

fn find_monitor_index(monitors: &[MonitorMetrics], target: Option<Monitor>) -> Option<usize> {
    let target = target?;
    let m = MonitorMetrics::from_tauri_monitor(&target);
    monitors.iter().position(|cand| cand.full_rect() == m.full_rect())
}

/// Enforce the canonical default window size (clamped only on smaller work areas) and center the
/// window on the monitor where the user currently has focus / cursor.
/// Safe to call while the window is hidden (zero visible jump on launch or wake from hibernation).
pub fn apply_default_geometry_and_center<R: Runtime>(win: &WebviewWindow<R>) -> bool {
    let was_maximized = win.is_maximized().unwrap_or(false);
    if was_maximized {
        let _ = win.unmaximize();
    }

    let raw_monitors = win.available_monitors().unwrap_or_default();
    let metrics: Vec<MonitorMetrics> = raw_monitors
        .iter()
        .map(MonitorMetrics::from_tauri_monitor)
        .collect();

    if metrics.is_empty() {
        let _ = win.set_min_size(Some(LogicalSize::new(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)));
        let _ = win.set_size(LogicalSize::new(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT));
        let _ = win.center();
        return was_maximized;
    }

    let focused_rect = detect_focused_monitor_rect_windows();

    // On Linux Wayland, tao's `cursor_position()` returns a synthetic `(0.0, 0.0)` because Wayland
    // does not expose global pointer coordinates; skip it so we don't falsely lock onto `(0, 0)`.
    #[cfg(target_os = "linux")]
    let on_wayland = is_wayland_backend();
    #[cfg(not(target_os = "linux"))]
    let on_wayland = false;

    let cursor_pos = if on_wayland {
        None
    } else {
        win.cursor_position().ok().map(|p| (p.x, p.y))
    };

    let current_idx = find_monitor_index(&metrics, win.current_monitor().ok().flatten());
    let primary_idx = find_monitor_index(&metrics, win.primary_monitor().ok().flatten());

    let Some(target_idx) = select_target_monitor_index(
        &metrics,
        focused_rect,
        cursor_pos,
        current_idx,
        primary_idx,
    ) else {
        let _ = win.set_min_size(Some(LogicalSize::new(MIN_WINDOW_WIDTH, MIN_WINDOW_HEIGHT)));
        let _ = win.set_size(LogicalSize::new(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT));
        let _ = win.center();
        return was_maximized;
    };

    let placement = compute_window_placement(
        metrics[target_idx],
        DEFAULT_WINDOW_WIDTH,
        DEFAULT_WINDOW_HEIGHT,
        MIN_WINDOW_WIDTH,
        MIN_WINDOW_HEIGHT,
    );

    let _ = win.set_min_size(Some(LogicalSize::new(
        placement.min_logical_width,
        placement.min_logical_height,
    )));

    #[cfg(target_os = "windows")]
    {
        // On mixed-DPI Windows multi-monitor setups, move to the target monitor first so Win32
        // resolves DPI for that display, then enforce exact physical size, then re-center in case
        // WM_DPICHANGED adjusted the frame during monitor transition.
        let _ = win.set_position(PhysicalPosition::new(
            placement.physical_x,
            placement.physical_y,
        ));
        let _ = win.set_size(PhysicalSize::new(
            placement.physical_width,
            placement.physical_height,
        ));
        let _ = win.set_position(PhysicalPosition::new(
            placement.physical_x,
            placement.physical_y,
        ));
    }

    #[cfg(target_os = "linux")]
    {
        // On Linux GTK (X11 & Wayland), LogicalSize passes exact logical dimensions directly to GTK
        // without depending on a stale pre-map window scale_factor.
        let _ = win.set_size(LogicalSize::new(
            placement.logical_width,
            placement.logical_height,
        ));
        if !on_wayland {
            let _ = win.set_position(LogicalPosition::new(
                placement.logical_x,
                placement.logical_y,
            ));
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = win.set_size(PhysicalSize::new(
            placement.physical_width,
            placement.physical_height,
        ));
        let _ = win.set_position(PhysicalPosition::new(
            placement.physical_x,
            placement.physical_y,
        ));
    }

    was_maximized
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(
        pos_x: i32,
        pos_y: i32,
        width: u32,
        height: u32,
        work_x: i32,
        work_y: i32,
        work_width: u32,
        work_height: u32,
        scale_factor: f64,
    ) -> MonitorMetrics {
        MonitorMetrics {
            pos_x,
            pos_y,
            width,
            height,
            work_x,
            work_y,
            work_width,
            work_height,
            scale_factor,
        }
    }

    #[test]
    fn test_center_1080p_100pct_dpi_with_taskbar() {
        let m = mon(0, 0, 1920, 1080, 0, 0, 1920, 1040, 1.0);
        let p = compute_window_placement(
            m,
            DEFAULT_WINDOW_WIDTH,
            DEFAULT_WINDOW_HEIGHT,
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        assert_eq!(p.logical_width, 1080.0);
        assert_eq!(p.logical_height, 700.0);
        assert_eq!(p.min_logical_width, 980.0);
        assert_eq!(p.min_logical_height, 640.0);
        assert_eq!(p.physical_width, 1080);
        assert_eq!(p.physical_height, 700);
        assert_eq!(p.physical_x, 420); // (1920 - 1080) / 2
        assert_eq!(p.physical_y, 170); // (1040 - 700) / 2
        assert_eq!(p.logical_x, 420.0);
        assert_eq!(p.logical_y, 170.0);
    }

    #[test]
    fn test_center_negative_offset_secondary_monitor_125pct_dpi() {
        // Left secondary monitor at (-1920, 0) with 125% scaling and 40px taskbar.
        let m = mon(-1920, 0, 1920, 1080, -1920, 0, 1920, 1040, 1.25);
        let p = compute_window_placement(
            m,
            DEFAULT_WINDOW_WIDTH,
            DEFAULT_WINDOW_HEIGHT,
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        // Logical work area is 1536 x 832 -> fits 1080 x 700 exactly.
        assert_eq!(p.logical_width, 1080.0);
        assert_eq!(p.logical_height, 700.0);
        assert_eq!(p.physical_width, 1350); // 1080 * 1.25
        assert_eq!(p.physical_height, 875); // 700 * 1.25
        assert_eq!(p.physical_x, -1635); // -1920 + (1920 - 1350) / 2
        assert_eq!(p.physical_y, 82); // (1040 - 875) / 2
        // Window stays strictly inside the monitor's work area.
        assert!(p.physical_x >= -1920);
        assert!(p.physical_x + p.physical_width as i32 <= 0);
        assert!(p.physical_y >= 0);
        assert!(p.physical_y + p.physical_height as i32 <= 1040);
    }

    #[test]
    fn test_center_150pct_dpi_clamps_height_to_work_area() {
        // 1920x1080 laptop at 150% DPI with 60px taskbar -> work area 1920x1020 -> logical 1280x680.
        let m = mon(0, 0, 1920, 1080, 0, 0, 1920, 1020, 1.5);
        let p = compute_window_placement(
            m,
            DEFAULT_WINDOW_WIDTH,
            DEFAULT_WINDOW_HEIGHT,
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        assert_eq!(p.logical_width, 1080.0);
        assert_eq!(p.logical_height, 680.0); // Clamped cleanly from 700 to 680
        assert_eq!(p.min_logical_width, 980.0);
        assert_eq!(p.min_logical_height, 640.0);
        assert_eq!(p.physical_width, 1620); // 1080 * 1.5
        assert_eq!(p.physical_height, 1020); // 680 * 1.5
        assert_eq!(p.physical_x, 150); // (1920 - 1620) / 2
        assert_eq!(p.physical_y, 0);
    }

    #[test]
    fn test_small_laptop_screen_clamps_both_size_and_min_size() {
        // 1366x768 laptop at 150% DPI -> logical work area ~910 x 485 (smaller than both default and min).
        let m = mon(0, 0, 1366, 768, 0, 0, 1366, 728, 1.5);
        let p = compute_window_placement(
            m,
            DEFAULT_WINDOW_WIDTH,
            DEFAULT_WINDOW_HEIGHT,
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        assert_eq!(p.logical_width, 910.0);
        assert_eq!(p.logical_height, 485.0);
        assert_eq!(p.min_logical_width, 910.0);
        assert_eq!(p.min_logical_height, 485.0);
        assert!(p.physical_width <= 1366);
        assert!(p.physical_height <= 728);
        assert!(p.physical_x >= 0);
        assert!(p.physical_y >= 0);
    }

    #[test]
    fn test_top_panel_and_hidpi_200pct_linux_logical_coords() {
        // Monitor above primary with negative Y offset, top GNOME bar (32 logical = 64 physical), 200% DPI.
        let m = mon(0, -2160, 3840, 2160, 0, -2096, 3840, 2096, 2.0);
        let p = compute_window_placement(
            m,
            DEFAULT_WINDOW_WIDTH,
            DEFAULT_WINDOW_HEIGHT,
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        assert_eq!(p.logical_width, 1080.0);
        assert_eq!(p.logical_height, 700.0);
        assert_eq!(p.physical_width, 2160);
        assert_eq!(p.physical_height, 1400);
        assert_eq!(p.physical_x, 840);
        assert_eq!(p.physical_y, -1748); // -2096 + (2096 - 1400) / 2
        assert_eq!(p.logical_x, 420.0);
        assert_eq!(p.logical_y, -874.0); // -1048 + (1048 - 700) / 2
    }

    #[test]
    fn test_select_target_monitor_prefers_focused_then_cursor_then_fallbacks() {
        let monitors = vec![
            mon(-1920, 0, 1920, 1080, -1920, 0, 1920, 1040, 1.0), // 0: left
            mon(0, 0, 2560, 1440, 0, 0, 2560, 1400, 1.25),        // 1: primary center
            mon(2560, 0, 1920, 1080, 2560, 0, 1920, 1040, 1.0),   // 2: right
        ];

        // 1. Focused monitor rect wins even when cursor sits on another monitor.
        assert_eq!(
            select_target_monitor_index(
                &monitors,
                Some((-1920, 0, 1920, 1080)),
                Some((500.0, 500.0)),
                Some(1),
                Some(1),
            ),
            Some(0)
        );

        // 2. Without focused monitor rect, cursor selects right monitor.
        assert_eq!(
            select_target_monitor_index(
                &monitors,
                None,
                Some((3000.0, 400.0)),
                Some(1),
                Some(1),
            ),
            Some(2)
        );

        // 3. Negative cursor coordinate selects left monitor.
        assert_eq!(
            select_target_monitor_index(
                &monitors,
                None,
                Some((-100.0, 200.0)),
                Some(1),
                Some(1),
            ),
            Some(0)
        );

        // 4. Cursor on exact outer boundary falls back to nearest monitor cleanly.
        assert_eq!(
            select_target_monitor_index(
                &monitors,
                None,
                Some((4480.0, 1080.0)),
                Some(1),
                Some(1),
            ),
            Some(2)
        );

        // 5. No focused rect and no cursor (e.g. Wayland): falls back to current -> primary -> 0.
        assert_eq!(
            select_target_monitor_index(&monitors, None, None, Some(2), Some(1)),
            Some(2)
        );
        assert_eq!(
            select_target_monitor_index(&monitors, None, None, None, Some(1)),
            Some(1)
        );
        assert_eq!(
            select_target_monitor_index(&monitors, None, None, None, None),
            Some(0)
        );
    }

    #[test]
    fn test_zero_work_area_falls_back_to_full_monitor_geometry() {
        let m = mon(0, 0, 1920, 1080, 0, 0, 0, 0, 1.0);
        let p = compute_window_placement(
            m,
            DEFAULT_WINDOW_WIDTH,
            DEFAULT_WINDOW_HEIGHT,
            MIN_WINDOW_WIDTH,
            MIN_WINDOW_HEIGHT,
        );
        assert_eq!(p.logical_width, 1080.0);
        assert_eq!(p.logical_height, 700.0);
        assert_eq!(p.physical_x, 420);
        assert_eq!(p.physical_y, 190);
    }

    #[test]
    fn test_default_constants_match_tauri_conf_json() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("valid tauri.conf.json");
        let main_win = &conf["app"]["windows"][0];
        assert_eq!(main_win["label"].as_str(), Some("main"));
        assert_eq!(main_win["width"].as_f64(), Some(DEFAULT_WINDOW_WIDTH));
        assert_eq!(main_win["height"].as_f64(), Some(DEFAULT_WINDOW_HEIGHT));
        assert_eq!(main_win["minWidth"].as_f64(), Some(MIN_WINDOW_WIDTH));
        assert_eq!(main_win["minHeight"].as_f64(), Some(MIN_WINDOW_HEIGHT));
        assert_eq!(main_win["visible"].as_bool(), Some(false));
    }
}
