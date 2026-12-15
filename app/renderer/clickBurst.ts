/**
 * 桌面壳层按钮被点下时，从按钮中心荡开两圈水波。
 * 圈先快后慢，外圈贴着按钮较短的一边。
 * 看得见的是一道水脊：外缘暗，往里是水色，脊上一条窄亮，内侧再暗一点。
 * 画在 body 上，按按钮圆角裁住。文件列表和右键菜单不跟。
 * 只画水波本身，不给按钮套位移滤镜——按下时的晃动感由 neumorphicButtons.css 的内阴影承担。
 * 系统开了「减少动效」就不播。
 */

import { ref } from 'vue';

/** 一圈从中心走到按钮边的时间。开头快，结尾慢。速度是 0.72 秒那一版的一半。 */
export const RIPPLE_MS = 1440;

/**
 * 跟圆的 CSS 缓动同一条。前半段已经走出大半，后半段才慢慢贴到边上。
 */
export const RIPPLE_EASE = { x1: 0.22, y1: 0.68, x2: 0.2, y2: 1 } as const;

/** 两圈。后面的更小、稍晚，直径都不超过按钮较短的一边。 */
export const RIPPLE_WAVES = [
  { portion: 1, delay: 0 },
  { portion: 0.62, delay: 260 },
] as const;

/** 最后一圈走完才卸掉。 */
export const CLICK_BURST_MS = RIPPLE_WAVES[RIPPLE_WAVES.length - 1].delay + RIPPLE_MS;

/** 描边画在半径两侧。半径收进这一截，整条细线才落在按钮里面。 */
export const RIPPLE_EDGE_PAD = 1.4;

/** 正圆半径。portion 为 1 时贴着按钮较短的一边，再让出描边。 */
export function ringRadius(diameter: number, portion: number): number {
  const raw = (diameter / 2) * portion - RIPPLE_EDGE_PAD;
  return Math.max(0.6, Math.round(raw * 100) / 100);
}

/** 这些是壳层上的操作按钮。文件行、最近打开里的文件名不算。 */
export const PLAIN_BURST_CLASSES = [
  'chrome-btn',
  'file-icon-btn',
  'file-toggle',
  'tab-new',
  'tab-close',
  'doc-outline-toggle',
  'action-item',
  'theme-card',
  'font-picker-button',
  'font-option',
  'recent-clear',
  'recent-icon',
  'recent-more',
] as const;

export type ButtonBox = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type RippleClip = ButtonBox & {
  radius: string;
};

export type BurstSpec = {
  id: number;
  x: number;
  y: number;
  rich: boolean;
  rippleX: number;
  rippleY: number;
  rippleDiameter: number;
  clip: RippleClip;
  /** 第一帧画出来的时刻。半径和透明度都从这里算。 */
  bornAt?: number;
};

export type BurstKind = 'rich' | 'plain';

export const clickBursts = ref<BurstSpec[]>([]);

const timers = new Set<number>();
let nextId = 1;

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return (min + max) / 2;
  return Math.min(max, Math.max(min, value));
}

/**
 * 水波是正圆，圆心用按钮中心，直径用较短的一边。
 * 点在边上也不会把圆心带过去。
 */
export function placeRipple(box: ButtonBox, _x = 0, _y = 0): { x: number; y: number; diameter: number } {
  const diameter = Math.max(0, Math.min(box.width, box.height));
  return {
    x: box.left + box.width / 2,
    y: box.top + box.height / 2,
    diameter,
  };
}

/** 整段里波有多强。开头和结尾是 0。 */
export function inkAmplitude(phase: number): number {
  if (phase <= 0 || phase >= 1) return 0;
  return Math.sin(Math.PI * phase);
}

function unitBezier(u: number, p1: number, p2: number): number {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return ((a * u + b) * u + c) * u;
}

function unitBezierSlope(u: number, p1: number, p2: number): number {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return (3 * a * u + 2 * b) * u + c;
}

/** 时间 0 到 1，换成水波走出的比例。开头走得快，临到边上慢下来。 */
export function rippleEase(time: number): number {
  if (time <= 0) return 0;
  if (time >= 1) return 1;
  let u = time;
  for (let i = 0; i < 8; i++) {
    const slope = unitBezierSlope(u, RIPPLE_EASE.x1, RIPPLE_EASE.x2);
    if (Math.abs(slope) < 1e-6) break;
    u = clamp(u - (unitBezier(u, RIPPLE_EASE.x1, RIPPLE_EASE.x2) - time) / slope, 0, 1);
  }
  return unitBezier(u, RIPPLE_EASE.y1, RIPPLE_EASE.y2);
}

/** 整圈最多三成看得见。再实会盖住字。 */
export const RIDGE_VISIBLE = 0.3;

/**
 * 透明度按匀速走。跟半径共用先快后慢的话，圈还没到边上就淡没了。
 * 刚离开中心时先别露出来，免得描边比半径还宽，糊成一块。
 * 最高只有三成，不要再涂到九成。
 */
export function rippleFade(linear: number): number {
  if (linear <= 0.14 || linear >= 1) return 0;
  const late = RIDGE_VISIBLE * 0.73;
  if (linear < 0.24) return (RIDGE_VISIBLE * (linear - 0.14)) / 0.1;
  if (linear < 0.7) return RIDGE_VISIBLE + ((late - RIDGE_VISIBLE) * (linear - 0.24)) / 0.46;
  return (late * (1 - linear)) / 0.3;
}

/** 水脊有多宽。圈还小的时候收窄，避免把按钮中间涂实。 */
export function ridgeWidth(radius: number): number {
  return Math.min(5.4, Math.max(1.6, radius * 0.55));
}

export type RidgeInk = { r: number; g: number; b: number; a: number };

function overInk(dst: RidgeInk, r: number, g: number, b: number, a: number): void {
  const outA = a + dst.a * (1 - a);
  if (outA <= 0.0001) {
    dst.a = 0;
    return;
  }
  dst.r = (r * a + dst.r * dst.a * (1 - a)) / outA;
  dst.g = (g * a + dst.g * dst.a * (1 - a)) / outA;
  dst.b = (b * a + dst.b * dst.a * (1 - a)) / outA;
  dst.a = outA;
}

/**
 * t 从 0（外缘）到 1（内缘）。
 * 外缘是暗的，脊上偏外一条窄亮，内侧再暗下去。两端都淡掉。
 */
export function ridgeInk(t: number): RidgeInk {
  const clamped = clamp(t, 0, 1);
  const win = Math.sin(Math.PI * clamped);
  const crest = Math.exp(-((clamped - 0.42) ** 2) / (2 * 0.045 ** 2));
  const body = Math.exp(-((clamped - 0.58) ** 2) / (2 * 0.22 ** 2));
  const shadow = Math.exp(-((clamped - 0.18) ** 2) / (2 * 0.11 ** 2));
  const trough = Math.exp(-((clamped - 0.84) ** 2) / (2 * 0.1 ** 2));
  const dst: RidgeInk = { r: 0, g: 0, b: 0, a: 0 };
  overInk(dst, 14, 52, 92, shadow * win * 0.72);
  overInk(dst, 10, 36, 70, trough * win * 0.55);
  overInk(dst, 126, 198, 222, body * win * 0.62);
  overInk(dst, 255, 255, 255, crest * Math.pow(win, 0.65) * 0.92);
  return dst;
}

let ridgeInkPeak = 0;

function inkPeak(): number {
  if (ridgeInkPeak > 0) return ridgeInkPeak;
  for (let i = 0; i <= 64; i++) ridgeInkPeak = Math.max(ridgeInkPeak, ridgeInk(i / 64).a);
  return ridgeInkPeak || 1;
}

function overPixel(
  dst: RidgeInk,
  src: RidgeInk,
  srcA: number,
): void {
  const outA = srcA + dst.a * (1 - srcA);
  if (outA <= 0.0001) {
    dst.a = 0;
    return;
  }
  dst.r = (src.r * srcA + dst.r * dst.a * (1 - srcA)) / outA;
  dst.g = (src.g * srcA + dst.g * dst.a * (1 - srcA)) / outA;
  dst.b = (src.b * srcA + dst.b * dst.a * (1 - srcA)) / outA;
  dst.a = outA;
}

/**
 * 把两圈水脊画进正圆里。每个像素只取样一次，透明度封在三成。
 * bitmap 是画布像素，cssDiameter 是按钮上的尺寸，放大后水脊不会变细。
 */
export function paintRidgeImage(
  data: Uint8ClampedArray,
  bitmap: number,
  elapsedMs: number,
  cssDiameter = bitmap,
): void {
  if (bitmap < 1 || data.length < bitmap * bitmap * 4) return;
  data.fill(0);
  if (bitmap < 2 || cssDiameter < 2) return;
  const scale = bitmap / cssDiameter;
  const cx = (bitmap - 1) / 2;
  const cy = cx;
  const peak = inkPeak();
  const waves: Array<{ radius: number; width: number; fade: number }> = [];
  for (const wave of RIPPLE_WAVES) {
    const linear = (elapsedMs - wave.delay) / RIPPLE_MS;
    if (linear <= 0 || linear >= 1) continue;
    const fade = rippleFade(linear);
    if (fade <= 0.01) continue;
    const target = ringRadius(cssDiameter, wave.portion);
    const radius = 0.6 + (target - 0.6) * rippleEase(linear);
    waves.push({ radius, width: ridgeWidth(radius), fade });
  }
  if (waves.length === 0) return;
  for (let y = 0; y < bitmap; y++) {
    for (let x = 0; x < bitmap; x++) {
      const dist = Math.hypot(x - cx, y - cy) / scale;
      const dst: RidgeInk = { r: 0, g: 0, b: 0, a: 0 };
      for (const wave of waves) {
        const t = (wave.radius + wave.width / 2 - dist) / wave.width;
        if (t <= 0 || t >= 1) continue;
        const ink = ridgeInk(t);
        const srcA = (ink.a / peak) * wave.fade;
        if (srcA <= 0.001) continue;
        overPixel(dst, ink, srcA);
      }
      if (dst.a <= 0) continue;
      const i = (y * bitmap + x) * 4;
      data[i] = Math.round(dst.r);
      data[i + 1] = Math.round(dst.g);
      data[i + 2] = Math.round(dst.b);
      data[i + 3] = Math.round(Math.min(dst.a, RIDGE_VISIBLE) * 255);
    }
  }
}

function clipOf(button: HTMLButtonElement): RippleClip {
  const rect = button.getBoundingClientRect();
  let radius = '0px';
  if (typeof getComputedStyle === 'function') {
    const read = getComputedStyle(button).borderRadius;
    if (read) radius = read;
  }
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    radius,
  };
}

export function burstKind(button: HTMLButtonElement): BurstKind | null {
  if (button.disabled) return null;
  if (button.classList.contains('tab-copy')) return 'rich';
  if (PLAIN_BURST_CLASSES.some((name) => button.classList.contains(name))) return 'plain';
  return null;
}

function buttonFromTarget(target: EventTarget | null): HTMLButtonElement | null {
  if (!(target instanceof Element)) return null;
  const found = target.closest('button');
  return found instanceof HTMLButtonElement ? found : null;
}

export function clearClickBursts(): void {
  for (const timer of timers) window.clearTimeout(timer);
  timers.clear();
  clickBursts.value = [];
}

export function spawnClickBurst(x: number, y: number, rich: boolean, button: HTMLButtonElement): BurstSpec | null {
  if (prefersReducedMotion()) return null;
  const clip = clipOf(button);
  const ripple = placeRipple(clip, x, y);
  const burst: BurstSpec = {
    id: nextId++,
    x,
    y,
    rich,
    rippleX: ripple.x,
    rippleY: ripple.y,
    rippleDiameter: ripple.diameter,
    clip,
  };
  clickBursts.value = [...clickBursts.value, burst];
  const timer = window.setTimeout(() => {
    timers.delete(timer);
    clickBursts.value = clickBursts.value.filter((item) => item.id !== burst.id);
  }, CLICK_BURST_MS);
  timers.add(timer);
  return burst;
}

/** 鼠标和触摸在按下的瞬间播。右键不播。 */
export function burstFromPointer(event: PointerEvent): BurstSpec | null {
  if (event.button !== 0) return null;
  const button = buttonFromTarget(event.target);
  const kind = button ? burstKind(button) : null;
  if (!kind) return null;
  return spawnClickBurst(event.clientX, event.clientY, kind === 'rich', button);
}

/**
 * 键盘确认按钮时没有 pointerdown。
 * detail 为 0 才是键盘或脚本；鼠标松开后的 click 已经在按下时播过。
 */
export function burstFromClick(event: MouseEvent): BurstSpec | null {
  if (event.detail !== 0) return null;
  const button = buttonFromTarget(event.target);
  const kind = button ? burstKind(button) : null;
  if (!kind) return null;
  const rect = button.getBoundingClientRect();
  return spawnClickBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, kind === 'rich', button);
}
