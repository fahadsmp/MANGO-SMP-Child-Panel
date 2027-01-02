'use strict';
// Global iPhone Liquid Glass Theme configuration, presets, validation, and SQLite settings persistence.
const db = require('./db');
const S = require('./secure');
const { HttpError, HEX } = S;

const PRESETS = {
  dark: {
    preset: 'dark',
    intensity: 78,
    blur: 22,
    transparency: 62,
    borderIntensity: 58,
    reflectionIntensity: 68,
    shadowIntensity: 58,
    cornerRoundness: 22,
    highlightBrightness: 64,
    accentColor: '#ffa726',
    highlightColor: '#ffffff',
  },
  light: {
    preset: 'light',
    intensity: 80,
    blur: 24,
    transparency: 56,
    borderIntensity: 65,
    reflectionIntensity: 78,
    shadowIntensity: 42,
    cornerRoundness: 22,
    highlightBrightness: 82,
    accentColor: '#ea580c',
    highlightColor: '#ffffff',
  },
  frosted: {
    preset: 'frosted',
    intensity: 90,
    blur: 30,
    transparency: 42,
    borderIntensity: 72,
    reflectionIntensity: 60,
    shadowIntensity: 62,
    cornerRoundness: 24,
    highlightBrightness: 70,
    accentColor: '#ffa726',
    highlightColor: '#e2e8f0',
  },
  clear: {
    preset: 'clear',
    intensity: 72,
    blur: 14,
    transparency: 82,
    borderIntensity: 68,
    reflectionIntensity: 88,
    shadowIntensity: 46,
    cornerRoundness: 24,
    highlightBrightness: 86,
    accentColor: '#38bdf8',
    highlightColor: '#ffffff',
  },
  custom: {
    preset: 'custom',
    intensity: 78,
    blur: 22,
    transparency: 62,
    borderIntensity: 58,
    reflectionIntensity: 68,
    shadowIntensity: 58,
    cornerRoundness: 22,
    highlightBrightness: 64,
    accentColor: '#ffa726',
    highlightColor: '#ffffff',
  },
};

const DEFAULT_GLASS = {
  enabled: true,
  ...PRESETS.dark,
  animationsEnabled: true,
  animationSpeed: 'normal',
  hoverEffects: true,
  floatingEffects: true,
  reflectionMovement: true,
};

const VALID_PRESETS = new Set(Object.keys(PRESETS));
const VALID_SPEEDS = new Set(['slow', 'normal', 'fast']);

const SETTING_KEYS = [
  'glass_enabled',
  'glass_preset',
  'glass_intensity',
  'glass_blur',
  'glass_transparency',
  'glass_border_intensity',
  'glass_reflection_intensity',
  'glass_shadow_intensity',
  'glass_corner_roundness',
  'glass_highlight_brightness',
  'glass_anim_enabled',
  'glass_anim_speed',
  'glass_hover_effects',
  'glass_floating_effects',
  'glass_reflection_movement',
  'glass_accent_color',
  'glass_highlight_color',
];

function boolVal(v, def = true) {
  if (v === undefined || v === null || v === '') return def;
  return !(v === false || v === 0 || v === '0' || v === 'false');
}

function clampInt(raw, def, min, max, label) {
  if (raw === undefined || raw === null || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new HttpError(400, 'invalid_input', `${label} must be between ${min} and ${max}.`);
  }
  return Math.round(n);
}

function cleanColor(raw, def, label) {
  if (raw === undefined || raw === null || raw === '') return def;
  const s = String(raw).trim().toLowerCase();
  if (!HEX.test(s)) {
    throw new HttpError(400, 'invalid_color', `${label} must be a 6-digit hex color like #ffa726.`);
  }
  return s;
}

function getGlassTheme() {
  const g = (k, d = null) => S.getSetting(k, d);
  const num = (k, def, min, max) => {
    const n = parseInt(g(k), 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const presetRaw = String(g('glass_preset', DEFAULT_GLASS.preset) || DEFAULT_GLASS.preset).toLowerCase();
  const preset = VALID_PRESETS.has(presetRaw) ? presetRaw : DEFAULT_GLASS.preset;
  const speedRaw = String(g('glass_anim_speed', DEFAULT_GLASS.animationSpeed) || DEFAULT_GLASS.animationSpeed).toLowerCase();
  const animationSpeed = VALID_SPEEDS.has(speedRaw) ? speedRaw : DEFAULT_GLASS.animationSpeed;
  const acRaw = g('glass_accent_color', DEFAULT_GLASS.accentColor);
  const hlRaw = g('glass_highlight_color', DEFAULT_GLASS.highlightColor);

  return {
    enabled: g('glass_enabled', '1') !== '0',
    preset,
    intensity: num('glass_intensity', DEFAULT_GLASS.intensity, 0, 100),
    blur: num('glass_blur', DEFAULT_GLASS.blur, 0, 45),
    transparency: num('glass_transparency', DEFAULT_GLASS.transparency, 0, 100),
    borderIntensity: num('glass_border_intensity', DEFAULT_GLASS.borderIntensity, 0, 100),
    reflectionIntensity: num('glass_reflection_intensity', DEFAULT_GLASS.reflectionIntensity, 0, 100),
    shadowIntensity: num('glass_shadow_intensity', DEFAULT_GLASS.shadowIntensity, 0, 100),
    cornerRoundness: num('glass_corner_roundness', DEFAULT_GLASS.cornerRoundness, 4, 36),
    highlightBrightness: num('glass_highlight_brightness', DEFAULT_GLASS.highlightBrightness, 0, 100),
    animationsEnabled: g('glass_anim_enabled', '1') !== '0',
    animationSpeed,
    hoverEffects: g('glass_hover_effects', '1') !== '0',
    floatingEffects: g('glass_floating_effects', '1') !== '0',
    reflectionMovement: g('glass_reflection_movement', '1') !== '0',
    accentColor: HEX.test(String(acRaw || '')) ? String(acRaw).toLowerCase() : DEFAULT_GLASS.accentColor,
    highlightColor: HEX.test(String(hlRaw || '')) ? String(hlRaw).toLowerCase() : DEFAULT_GLASS.highlightColor,
  };
}

function validateGlassPayload(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'invalid_input', 'Invalid glass theme payload.');
  }
  const cur = getGlassTheme();
  const presetRaw = input.preset === undefined ? cur.preset : String(input.preset || '').trim().toLowerCase();
  if (!VALID_PRESETS.has(presetRaw)) {
    throw new HttpError(400, 'invalid_preset', 'Theme appearance must be light, dark, frosted, clear, or custom.');
  }
  const speedRaw = input.animationSpeed === undefined ? cur.animationSpeed : String(input.animationSpeed || '').trim().toLowerCase();
  if (!VALID_SPEEDS.has(speedRaw)) {
    throw new HttpError(400, 'invalid_input', 'Animation speed must be slow, normal, or fast.');
  }

  return {
    enabled: boolVal(input.enabled, cur.enabled),
    preset: presetRaw,
    intensity: clampInt(input.intensity, cur.intensity, 0, 100, 'Glass intensity'),
    blur: clampInt(input.blur, cur.blur, 0, 45, 'Background blur'),
    transparency: clampInt(input.transparency, cur.transparency, 0, 100, 'Glass transparency'),
    borderIntensity: clampInt(input.borderIntensity, cur.borderIntensity, 0, 100, 'Border intensity'),
    reflectionIntensity: clampInt(input.reflectionIntensity, cur.reflectionIntensity, 0, 100, 'Reflection intensity'),
    shadowIntensity: clampInt(input.shadowIntensity, cur.shadowIntensity, 0, 100, 'Shadow intensity'),
    cornerRoundness: clampInt(input.cornerRoundness, cur.cornerRoundness, 4, 36, 'Corner roundness'),
    highlightBrightness: clampInt(input.highlightBrightness, cur.highlightBrightness, 0, 100, 'Highlight brightness'),
    animationsEnabled: boolVal(input.animationsEnabled, cur.animationsEnabled),
    animationSpeed: speedRaw,
    hoverEffects: boolVal(input.hoverEffects, cur.hoverEffects),
    floatingEffects: boolVal(input.floatingEffects, cur.floatingEffects),
    reflectionMovement: boolVal(input.reflectionMovement, cur.reflectionMovement),
    accentColor: cleanColor(input.accentColor, cur.accentColor, 'Accent color'),
    highlightColor: cleanColor(input.highlightColor, cur.highlightColor, 'Highlight color'),
  };
}

function toSettingPairs(norm) {
  return {
    glass_enabled: norm.enabled ? '1' : '0',
    glass_preset: norm.preset,
    glass_intensity: String(norm.intensity),
    glass_blur: String(norm.blur),
    glass_transparency: String(norm.transparency),
    glass_border_intensity: String(norm.borderIntensity),
    glass_reflection_intensity: String(norm.reflectionIntensity),
    glass_shadow_intensity: String(norm.shadowIntensity),
    glass_corner_roundness: String(norm.cornerRoundness),
    glass_highlight_brightness: String(norm.highlightBrightness),
    glass_anim_enabled: norm.animationsEnabled ? '1' : '0',
    glass_anim_speed: norm.animationSpeed,
    glass_hover_effects: norm.hoverEffects ? '1' : '0',
    glass_floating_effects: norm.floatingEffects ? '1' : '0',
    glass_reflection_movement: norm.reflectionMovement ? '1' : '0',
    glass_accent_color: norm.accentColor,
    glass_highlight_color: norm.highlightColor,
  };
}

function saveGlassTheme(input, adminEmail, req) {
  const norm = validateGlassPayload(input);
  const pairs = toSettingPairs(norm);
  db.tx(() => {
    Object.entries(pairs).forEach(([k, val]) => S.setSetting(k, val));
  });
  S.audit(adminEmail, 'settings.glass_theme', norm, req);
  return getGlassTheme();
}

function resetGlassTheme(adminEmail, req) {
  const pairs = toSettingPairs(DEFAULT_GLASS);
  db.tx(() => {
    Object.entries(pairs).forEach(([k, val]) => S.setSetting(k, val));
  });
  S.audit(adminEmail, 'settings.glass_theme_reset', {}, req);
  return getGlassTheme();
}

module.exports = {
  PRESETS,
  DEFAULT_GLASS,
  SETTING_KEYS,
  getGlassTheme,
  validateGlassPayload,
  toSettingPairs,
  saveGlassTheme,
  resetGlassTheme,
};
