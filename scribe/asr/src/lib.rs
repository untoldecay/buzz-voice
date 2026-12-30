//! scribe-asr: a small C ABI over tinyasr for one browser Worker (wasm32-unknown-unknown, one thread).
//!
//! Everything is called from JavaScript through plain `extern "C"` exports; handles are pointers (u32 in wasm32).
//! Strings going out are NUL-terminated UTF-8 owned by the library: valid until the next call that returns a string
//! from the same object (or, for `scribe_last_error`, until the next error). Strings coming in are NUL-terminated
//! UTF-8 in buffers from `scribe_alloc`.
//!
//! Live sessions differ from tinyasr's own in two ways (both to keep memory bounded in a long dictation):
//! - `reset_on_final` (default on): after each final sentence the tinyasr session is dropped and a new one starts;
//!   the audio heard after the last final word is replayed into it, so nothing is lost. Times stay absolute.
//! - `max_open_s` (default 25 s): if no final came for that much audio (upstream issue #127: the VAD hears speech
//!   but the model writes nothing, and every re-decode covers all of it), the session is finished and restarted.
//!
//! Imports: `env.now() -> f64`, a monotonic clock in seconds (performance.now() / 1000), used by tinyasr to space
//! its re-decodes by how long they take.

use std::cell::RefCell;
use std::ffi::{CStr, c_char};

use tinyasr::{Event, Files, Models, Options, Session, Word};

const SR: usize = 16_000;

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    fn now() -> f64;
}

thread_local! {
    static ERR: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_err(e: &str) {
    ERR.with(|b| {
        let mut b = b.borrow_mut();
        b.clear();
        b.extend_from_slice(e.as_bytes());
        b.push(0);
    });
}

fn put(out: &mut Vec<u8>, s: &str) -> *const c_char {
    out.clear();
    out.extend_from_slice(s.as_bytes());
    out.push(0);
    out.as_ptr() as *const c_char
}

/// # Safety: p is null or points to n bytes.
unsafe fn bytes<'a>(p: *const u8, n: usize) -> Option<&'a [u8]> {
    if p.is_null() || n == 0 { None } else { Some(unsafe { core::slice::from_raw_parts(p, n) }) }
}

/// # Safety: p is null or points to n floats.
unsafe fn samples<'a>(p: *const f32, n: usize) -> &'a [f32] {
    if p.is_null() || n == 0 { &[] } else { unsafe { core::slice::from_raw_parts(p, n) } }
}

/// # Safety: p is null or NUL-terminated.
unsafe fn text<'a>(p: *const c_char) -> &'a str {
    if p.is_null() { "" } else { unsafe { CStr::from_ptr(p) }.to_str().unwrap_or("") }
}

fn esc(s: &str, o: &mut String) {
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
}

/// Words as text: a space before each word except the first and those marked `join` (Khmer, Chinese units).
fn join(ws: &[Word], o: &mut String) {
    for w in ws {
        if !o.is_empty() && !w.join && !o.ends_with(['\n', ' ']) {
            o.push(' ');
        }
        o.push_str(w.text.trim_start());
    }
}

// ---------------------------------------------------------------- memory

/// n bytes, 16-byte aligned (audio, model files, strings). Null on failure.
#[unsafe(no_mangle)]
pub extern "C" fn scribe_alloc(n: usize) -> *mut u8 {
    let Ok(l) = core::alloc::Layout::from_size_align(n.max(1), 16) else { return core::ptr::null_mut() };
    // SAFETY: nonzero size.
    unsafe { std::alloc::alloc(l) }
}

/// # Safety: p came from scribe_alloc(n) with the same n.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_free(p: *mut u8, n: usize) {
    if p.is_null() {
        return;
    }
    let l = core::alloc::Layout::from_size_align(n.max(1), 16).unwrap();
    unsafe { std::alloc::dealloc(p, l) }
}

/// The reason of the last failure (NUL-terminated), or "" if none yet.
#[unsafe(no_mangle)]
pub extern "C" fn scribe_last_error() -> *const c_char {
    ERR.with(|b| {
        let mut b = b.borrow_mut();
        if b.is_empty() {
            b.push(0);
        }
        b.as_ptr() as *const c_char
    })
}

/// tinyasr's API / model-format version (10 at the pinned commit).
#[unsafe(no_mangle)]
pub extern "C" fn scribe_version() -> u32 {
    tinyasr::version()
}

// ---------------------------------------------------------------- recognizer models

pub struct ScribeModels {
    m: Models,
    langs: Vec<u8>, // "fr,de\0"
}

/// Load a recognizer: `asr` = the .tzf file (uncompressed), `vad` = silero_vad.onnx (uncompressed). Bytes are
/// copied: free them after. Null on failure (scribe_last_error).
///
/// # Safety: (pointer, length) pairs are valid.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_models_load(asr: *const u8, asr_len: usize, vad: *const u8, vad_len: usize) -> *mut ScribeModels {
    let (Some(asr), Some(vad)) = (unsafe { bytes(asr, asr_len) }, unsafe { bytes(vad, vad_len) }) else {
        set_err("scribe_models_load: missing recognizer or VAD bytes");
        return core::ptr::null_mut();
    };
    match Models::load(Files { asr, vad }) {
        Ok(m) => {
            let mut langs = m.langs().join(",").into_bytes();
            langs.push(0);
            Box::into_raw(Box::new(ScribeModels { m, langs }))
        }
        Err(e) => {
            set_err(e);
            core::ptr::null_mut()
        }
    }
}

/// The model's language codes, comma-separated ("fr,de"). Lives as long as the models.
///
/// # Safety: m from scribe_models_load.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_models_langs(m: *const ScribeModels) -> *const c_char {
    unsafe { m.as_ref() }.map_or(core::ptr::null(), |m| m.langs.as_ptr() as *const c_char)
}

/// Free models, after every session using them.
///
/// # Safety: m from scribe_models_load (or null).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_models_free(m: *mut ScribeModels) {
    if !m.is_null() {
        drop(unsafe { Box::from_raw(m) });
    }
}

// ---------------------------------------------------------------- live session

pub struct ScribeSession {
    m: &'static Models,
    lang: String,
    beam: u32,
    low_cpu: bool,
    reset_on_final: bool,
    max_open: usize, // samples
    s: Session<'static>,
    base: usize,    // absolute sample where the current tinyasr session starts
    hist: Vec<f32>, // the current session's audio (from `base`), kept only with reset_on_final
    sess_len: usize, // samples the current tinyasr session has heard
    since_final: usize,
    out: Vec<u8>,
    restarts: u32,
}

fn new_session(m: &'static Models, lang: &str, beam: u32, low_cpu: bool) -> Result<Session<'static>, String> {
    let opt = Options {
        clock: Some(Box::new(|| unsafe { now() })),
        decode_rtf: 0.1,
        beam: if beam == 0 { tinyasr::DEFAULT_BEAM } else { beam as usize },
        low_cpu,
    };
    Session::new(m, lang, opt)
}

impl ScribeSession {
    /// Start over after the audio heard so far (times continue).
    fn restart_after(&mut self) {
        self.base += self.sess_len;
        self.sess_len = 0;
        self.hist.clear();
        self.since_final = 0;
        self.restart();
    }

    fn restart(&mut self) {
        // the language and models were valid a moment ago: this cannot fail
        self.s = new_session(self.m, &self.lang, self.beam, self.low_cpu).expect("session restart");
        self.restarts += 1;
    }

    /// Turns tinyasr events into ours (absolute times), restarting the session after a final when asked.
    fn handle(&mut self, mut ev: Vec<Event>, o: &mut Vec<String>) {
        loop {
            let mut cut: Option<f32> = None;
            for e in ev.drain(..) {
                match e {
                    Event::Commit(ws) if !ws.is_empty() => {
                        let t0 = self.base as f32 / SR as f32;
                        let mut t = String::new();
                        join(&ws, &mut t);
                        let mut s = String::from("{\"type\":\"final\",\"text\":");
                        esc(t.trim(), &mut s);
                        s.push_str(&format!(",\"start\":{:.2},\"end\":{:.2}}}", t0 + ws[0].start, t0 + ws[ws.len() - 1].end));
                        o.push(s);
                        cut = Some(ws[ws.len() - 1].end);
                        self.since_final = 0;
                    }
                    // Replace only comes from tinypar at finish; tinypar is not loaded here
                    Event::Commit(_) | Event::Replace(_) => {}
                    Event::Partial { open, tail } => {
                        let mut t = String::new();
                        join(&open, &mut t);
                        join(&tail, &mut t);
                        let mut s = String::from("{\"type\":\"partial\",\"text\":");
                        esc(t.trim(), &mut s);
                        s.push('}');
                        o.push(s);
                    }
                    Event::Eou { at, p } => {
                        o.push(format!("{{\"type\":\"eou\",\"at\":{:.2},\"p\":{:.3}}}", self.base as f32 / SR as f32 + at, p));
                    }
                }
            }
            let Some(end) = cut.filter(|_| self.reset_on_final) else { return };
            // new session from the end of the last final word; replay what it has not heard
            let k = ((end.max(0.0) * SR as f32) as usize).min(self.hist.len());
            let tail = self.hist.split_off(k);
            self.base += k;
            self.hist = tail;
            self.sess_len = self.hist.len();
            self.restart();
            o.push("{\"type\":\"partial\",\"text\":\"\"}".into());
            if self.hist.is_empty() {
                return;
            }
            let replay = self.hist.clone();
            ev = self.s.push(&replay);
        }
    }

    fn json(&mut self, o: Vec<String>) -> *const c_char {
        let s = format!("[{}]", o.join(","));
        put(&mut self.out, &s)
    }
}

/// A live session in exactly one language (`lang`: a code of the model, e.g. "fr"). `beam`: full-context beam
/// width (0: tinyasr default 4; 1: greedy, fastest). `low_cpu`: non-zero saves CPU. `reset_on_final`: non-zero
/// restarts the tinyasr session after each final (see the module doc). `max_open_s`: force a final/restart after
/// that many seconds without one (0: 25 s; negative: never). Null on failure (scribe_last_error).
///
/// # Safety: m from scribe_models_load, outliving the session; lang NUL-terminated.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_session_new(
    m: *const ScribeModels,
    lang: *const c_char,
    beam: u32,
    low_cpu: i32,
    reset_on_final: i32,
    max_open_s: f32,
) -> *mut ScribeSession {
    // SAFETY: the caller keeps the models alive while the session lives.
    let Some(sm): Option<&'static ScribeModels> = (unsafe { m.as_ref() }) else {
        set_err("scribe_session_new: no models");
        return core::ptr::null_mut();
    };
    let lang = unsafe { text(lang) }.to_string();
    let m = &sm.m;
    match new_session(m, &lang, beam, low_cpu != 0) {
        Ok(s) => {
            let lang = s.lang().to_string();
            let max_open = if max_open_s < 0.0 { usize::MAX } else if max_open_s == 0.0 { 25 * SR } else { (max_open_s * SR as f32) as usize };
            Box::into_raw(Box::new(ScribeSession {
                m,
                lang,
                beam,
                low_cpu: low_cpu != 0,
                reset_on_final: reset_on_final != 0,
                max_open,
                s,
                base: 0,
                hist: Vec::new(),
                sess_len: 0,
                since_final: 0,
                out: Vec::new(),
                restarts: 0,
            }))
        }
        Err(e) => {
            set_err(&e);
            core::ptr::null_mut()
        }
    }
}

/// Feed n samples (16 kHz mono f32 in [-1, 1], any n). Returns a JSON array of events, in order:
/// {"type":"partial","text"} (replaces the previous partial; "" clears it), {"type":"final","text","start","end"}
/// (seconds from the session start; a final also ends the current partial), {"type":"eou","at","p"} (diagnostics:
/// end-of-turn probability at a pause).
///
/// # Safety: s from scribe_session_new; pcm null or n floats.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_session_push(s: *mut ScribeSession, pcm: *const f32, n: usize) -> *const c_char {
    let Some(s) = (unsafe { s.as_mut() }) else { return core::ptr::null() };
    let x = unsafe { samples(pcm, n) };
    let mut o = Vec::new();
    if s.reset_on_final {
        s.hist.extend_from_slice(x);
    }
    s.since_final += x.len();
    s.sess_len += x.len();
    let ev = s.s.push(x);
    s.handle(ev, &mut o);
    if s.since_final > s.max_open {
        // #127 guard: finish what is there (may write nothing), then start over from here
        let ev = s.s.finish();
        let keep = s.reset_on_final;
        s.reset_on_final = false;
        s.handle(ev, &mut o);
        s.reset_on_final = keep;
        s.restart_after();
        o.push("{\"type\":\"partial\",\"text\":\"\"}".into());
    }
    s.json(o)
}

/// End of audio: the last events (everything still open becomes final). The session can then take new audio
/// (it starts over, times continue).
///
/// # Safety: s from scribe_session_new.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_session_finish(s: *mut ScribeSession) -> *const c_char {
    let Some(s) = (unsafe { s.as_mut() }) else { return core::ptr::null() };
    let mut o = Vec::new();
    let ev = s.s.finish();
    let keep = s.reset_on_final;
    s.reset_on_final = false;
    s.handle(ev, &mut o);
    s.reset_on_final = keep;
    s.restart_after();
    s.json(o)
}

/// Drop everything heard (no events) and start over at time 0.
///
/// # Safety: s from scribe_session_new.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_session_reset(s: *mut ScribeSession) {
    if let Some(s) = unsafe { s.as_mut() } {
        s.restart_after();
        s.base = 0;
    }
}

/// How many times the tinyasr session was restarted (finals with reset_on_final, #127 guard, finish, reset).
///
/// # Safety: s from scribe_session_new.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_session_restarts(s: *const ScribeSession) -> u32 {
    unsafe { s.as_ref() }.map_or(0, |s| s.restarts)
}

/// # Safety: s from scribe_session_new (or null).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_session_free(s: *mut ScribeSession) {
    if !s.is_null() {
        drop(unsafe { Box::from_raw(s) });
    }
}

// ---------------------------------------------------------------- language id (tinylid)

pub struct ScribeLid {
    m: tinyasr::lid::Model,
    out: Vec<u8>,
}

/// Load tinylid (tinylid.bin, uncompressed) with Silero VAD (so it hears only the speech). Null on failure.
///
/// # Safety: (pointer, length) pairs are valid.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_lid_load(lid: *const u8, lid_len: usize, vad: *const u8, vad_len: usize) -> *mut ScribeLid {
    let Some(b) = (unsafe { bytes(lid, lid_len) }) else {
        set_err("scribe_lid_load: no tinylid bytes");
        return core::ptr::null_mut();
    };
    let mut m = match tinyasr::lid::Model::from_bytes(b) {
        Ok(m) => m,
        Err(e) => {
            set_err(e);
            return core::ptr::null_mut();
        }
    };
    if let Some(v) = unsafe { bytes(vad, vad_len) } {
        if let Err(e) = m.set_vad(v) {
            set_err(e);
            return core::ptr::null_mut();
        }
    }
    Box::into_raw(Box::new(ScribeLid { m, out: Vec::new() }))
}

/// Which of `candidates` (comma-separated codes, e.g. "fr,de,en,es,it,pt"; "" = any) is spoken in n samples of
/// 16 kHz audio (first 30 s of speech used). JSON {"lang":"fr","p":0.94}, or {"lang":null,"p":0} when there is no
/// speech or no known candidate.
///
/// # Safety: l from scribe_lid_load; pcm n floats; candidates NUL-terminated or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_lid_detect(l: *mut ScribeLid, pcm: *const f32, n: usize, candidates: *const c_char) -> *const c_char {
    let Some(l) = (unsafe { l.as_mut() }) else { return core::ptr::null() };
    let c = unsafe { text(candidates) };
    let cands: Vec<&str> = c.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
    let r = l.m.detect(unsafe { samples(pcm, n) }, &cands);
    let s = match r {
        Some((lang, p)) => {
            let mut s = String::from("{\"lang\":");
            esc(&lang, &mut s);
            s.push_str(&format!(",\"p\":{:.4}}}", p));
            s
        }
        None => "{\"lang\":null,\"p\":0}".into(),
    };
    put(&mut l.out, &s)
}

/// # Safety: l from scribe_lid_load (or null).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn scribe_lid_free(l: *mut ScribeLid) {
    if !l.is_null() {
        drop(unsafe { Box::from_raw(l) });
    }
}
