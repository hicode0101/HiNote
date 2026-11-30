//! Absolute paths for files/folders dropped from the OS onto the webview.
//!
//! `dragDropEnabled` stays false so HTML5 drag events (tree→editor drags)
//! keep working, but both engines hide dropped-item paths from page JS
//! (`File.path` is Electron-only). Bridge the gap per engine:
//!
//! - Windows: the page forwards the dropped `File` objects via
//!   `chrome.webview.postMessageWithAdditionalObjects("hinote-drop-files",
//!   files)` and this hook reads their absolute paths (`ICoreWebView2File::
//!   Path`) and emits them back as the `dropped-paths` event. Requires
//!   WebView2 Runtime ≥ 1.0.1774.30 (Evergreen runtimes are auto-updated).
//! - macOS: tauri's own drag-drop handler would swallow every drag (it
//!   always claims the drop, killing the in-page HTML5 drags), so instead
//!   swizzle wry's `performDragOperation:` on the webview: when the dragging
//!   pasteboard carries file names, collect them and emit `dropped-paths`;
//!   otherwise call the original implementation and let WebKit run the
//!   normal HTML5 drag flow.

use tauri::AppHandle;

#[cfg(windows)]
const DROP_MARKER: &str = "hinote-drop-files";
pub const DROP_EVENT: &str = "dropped-paths";

#[cfg(windows)]
pub fn install(app: &AppHandle, window: &tauri::WebviewWindow) {
  use tauri::Emitter;
  use webview2_com::{
    Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2},
    take_pwstr, WebMessageReceivedEventHandler,
  };
  use windows::core::{Interface, PWSTR};

  let app = app.clone();
  let _ = window.with_webview(move |webview| {
    let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
      return;
    };
    // Runs for every postMessage (Tauri IPC included); the marker check
    // keeps regular traffic at one cheap string allocation.
    let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
      let Some(args) = args else {
        return Ok(());
      };
      let message = {
        let mut json = PWSTR::null();
        unsafe { args.WebMessageAsJson(&mut json)? };
        take_pwstr(json)
      };
      if !message.contains(DROP_MARKER) {
        return Ok(());
      }
      let Ok(args2) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else {
        return Ok(());
      };
      let Ok(objects) = (unsafe { args2.AdditionalObjects() }) else {
        return Ok(());
      };
      let mut count = 0u32;
      if (unsafe { objects.Count(&mut count) }).is_err() || count == 0 {
        return Ok(());
      }
      let mut paths = Vec::new();
      for i in 0..count {
        // Collection entries can be null / non-file objects; skip those.
        let Ok(obj) = (unsafe { objects.GetValueAtIndex(i) }) else {
          continue;
        };
        let Ok(file) = obj.cast::<ICoreWebView2File>() else {
          continue;
        };
        let mut path = PWSTR::null();
        if unsafe { file.Path(&mut path) }.is_ok() {
          let path = take_pwstr(path);
          if !path.is_empty() {
            paths.push(path);
          }
        }
      }
      if !paths.is_empty() {
        let _ = app.emit(DROP_EVENT, paths);
      }
      Ok(())
    }));
    // WebView2 holds its own reference after registration, so the Rust
    // wrapper can drop here (same lifetime pattern as wry's IPC handler).
    let mut token = 0i64;
    let _ = unsafe { core.add_WebMessageReceived(&handler, &mut token) };
  });
}

#[cfg(target_os = "macos")]
pub fn install(app: &AppHandle, window: &tauri::WebviewWindow) {
  macos::install(app, window);
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn install(_app: &AppHandle, _window: &tauri::WebviewWindow) {}

#[cfg(target_os = "macos")]
mod macos {
  use std::ffi::CStr;
  use std::sync::OnceLock;

  use objc2::runtime::{AnyObject, Bool, Imp, ProtocolObject, Sel};
  use objc2::sel;
  #[allow(deprecated)]
  use objc2_app_kit::{NSDraggingInfo, NSFilenamesPboardType};
  use objc2_foundation::{NSArray, NSString};
  use tauri::{AppHandle, Emitter};

  use super::DROP_EVENT;

  /// The app handle is needed inside a plain C-style IMP, which cannot
  /// capture it like a closure would.
  static APP: OnceLock<AppHandle> = OnceLock::new();
  /// The original wry implementation, called for non-file drags.
  static ORIGINAL_PERFORM_DRAG_OPERATION: OnceLock<Imp> = OnceLock::new();
  /// Swizzling is global to the class — run it exactly once per process.
  static SWIZZLED: OnceLock<()> = OnceLock::new();

  pub fn install(app: &AppHandle, window: &tauri::WebviewWindow) {
    let _ = APP.set(app.clone());
    let _ = window.with_webview(move |webview| {
      if SWIZZLED.get().is_some() {
        return;
      }
      // The webview's class is wry's `WryWebView`, only knowable at runtime.
      let Some(obj) = (unsafe { (webview.inner() as *const AnyObject).as_ref() }) else {
        return;
      };
      let Some(method) = obj.class().instance_method(sel!(performDragOperation:)) else {
        return;
      };
      let new_imp: unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool =
        swizzled_perform_drag_operation;
      // Runs on the main thread like every drop, so storing the original
      // before the swap leaves no window where an IMP is missing.
      let _ = ORIGINAL_PERFORM_DRAG_OPERATION.set(method.implementation());
      unsafe { method.set_implementation(std::mem::transmute(new_imp)) };
      let _ = SWIZZLED.set(());
    });
  }

  unsafe extern "C-unwind" fn swizzled_perform_drag_operation(
    this: *mut AnyObject,
    cmd: Sel,
    drag_info: *mut AnyObject,
  ) -> Bool {
    let paths = collect_paths(drag_info);
    if !paths.is_empty() {
      // External file/folder drag: consume it and report the absolute paths.
      if let Some(app) = APP.get() {
        let _ = app.emit(DROP_EVENT, paths);
      }
      return Bool::YES;
    }
    // In-page (tree → editor) or text drag: call wry's shim, whose default
    // handler defers to WebKit so the normal HTML5 drag events fire.
    let Some(orig) = ORIGINAL_PERFORM_DRAG_OPERATION.get() else {
      return Bool::NO;
    };
    let orig: unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> Bool =
      std::mem::transmute(*orig);
    orig(this, cmd, drag_info)
  }

  /// `NSFilenamesPboardType` entries of the dragging pasteboard — present
  /// for Finder drags (files and folders alike), absent for in-page/text
  /// drags (which only carry the DOM drag's custom MIME types).
  #[allow(deprecated)] // same constant wry itself reads the paths with
  unsafe fn collect_paths(drag_info: *mut AnyObject) -> Vec<String> {
    let Some(info) = (unsafe { (drag_info as *const ProtocolObject<dyn NSDraggingInfo>).as_ref() })
    else {
      return Vec::new();
    };
    let pb = info.draggingPasteboard();
    let types = NSArray::arrayWithObject(NSFilenamesPboardType);
    let Some(available) = pb.availableTypeFromArray(&types) else {
      return Vec::new();
    };
    let Some(plist) = pb.propertyListForType(&available) else {
      return Vec::new();
    };
    let Ok(arr) = plist.downcast::<NSArray>() else {
      return Vec::new();
    };
    (&arr)
      .into_iter()
      .filter_map(|obj| obj.downcast::<NSString>().ok())
      .map(|s| unsafe { CStr::from_ptr(s.UTF8String()) }.to_string_lossy().into_owned())
      .collect()
  }
}
