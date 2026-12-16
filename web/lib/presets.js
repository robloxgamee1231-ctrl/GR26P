export const GAME_JOLT_META = {
  url: "https://gamejolt.com/games/grannyremake2026/1071536",
  gameId: 1071536,
  developer: "Candy (@Candy522)",
  engine: "Unity",
  pc: {
    version: "1.7.7",
    filename: "granny-remake-2026-pc-v.1.77.zip",
    filesizeBytes: 594077947,
    executablePath: "Granny Remake 2026 PC V.1.77/Granny_Remake_2026.exe",
  },
  mobile: {
    version: "1.8.53",
    filename: "granny-rmake-2026-mobile-1.853.apk",
    filesizeBytes: 249021593,
  },
};

export function createDefaultKeymap() {
  return {
    schema_version: 1,
    profile_name: "granny_pc_default",
    provenance:
      "Official Granny PC bindings (WASD/E/Space/F/C/R/LMB/Esc) plus mobile V.1.8.53 optional Lantern/Mic slots. Normalized screen coordinates are UNVERIFIED placeholder positions until calibrated on a screenshot or in-game with F2.",
    calibrated: false,
    mouse: {
      enabled: true,
      sensitivity_x: 2.4,
      sensitivity_y: 2.0,
      invert_y: false,
      look_zone: {
        left: 0.45,
        top: 0.12,
        right: 0.98,
        bottom: 0.88,
      },
      recenter_margin: 0.04,
      capture_on_click: false,
      fallback_hover_look: true,
    },
    joystick: {
      center_x: 0.16,
      center_y: 0.72,
      radius: 0.11,
      deadzone: 0.08,
      allow_arrow_keys: true,
      sprint_modifier_enabled: false,
      sprint_radius_multiplier: 1.0,
    },
    buttons: [
      { id: "interact", label: "Pickup / Interact", keys: ["E"], x: 0.82, y: 0.44, hold: true, verified_position: false },
      { id: "drop", label: "Drop Item", keys: ["SPACE"], x: 0.90, y: 0.72, hold: false, verified_position: false },
      { id: "use_place_disarm", label: "Use / Place / Disarm Trap", keys: ["F"], x: 0.74, y: 0.60, hold: true, verified_position: false },
      { id: "crouch", label: "Crouch / Stand", keys: ["C", "CTRL_LEFT"], x: 0.90, y: 0.86, hold: false, verified_position: false },
      { id: "hide", label: "Hide / Unhide", keys: ["R"], x: 0.74, y: 0.78, hold: false, verified_position: false },
      { id: "shoot", label: "Shoot / Spray", keys: ["MOUSE_LEFT"], x: 0.82, y: 0.60, hold: true, verified_position: false },
      { id: "pause", label: "Pause Menu", keys: ["ESCAPE"], x: 0.94, y: 0.08, hold: false, verified_position: false },
      { id: "lantern", label: "Lantern Toggle (V.1.8.53)", keys: ["L"], x: 0.66, y: 0.16, hold: false, verified_position: false },
      { id: "mic", label: "Microphone Toggle (V.1.8.53)", keys: ["M"], x: 0.56, y: 0.16, hold: false, verified_position: false },
    ],
    overlay: {
      toggle_cursor_key: "TAB",
      toggle_cursor_alt_key: "F1",
      calibrate_key: "F2",
      toggle_hud_key: "F3",
      show_pill_in_play_mode: true,
      show_key_hints: false,
      auto_capture_on_resume: false,
    },
  };
}
