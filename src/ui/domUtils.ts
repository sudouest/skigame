import { INPUT_IGNORE_ATTR } from '../core/input';

export function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function createBtn(
  doc: Document,
  className: string,
  text?: string,
  onClick?: () => void,
): HTMLButtonElement {
  const btn = createEl(doc, 'button', className, text);
  btn.type = 'button';
  if (onClick) btn.addEventListener('click', onClick);
  return btn;
}

export function createHtmlEl<K extends 'div' | 'span'>(
  doc: Document,
  tag: K,
  className: string,
  html: string,
  ariaHidden = false,
): HTMLElementTagNameMap[K] {
  const el = createEl(doc, tag, className);
  el.innerHTML = html;
  if (ariaHidden) setAttr(el, 'aria-hidden', 'true');
  return el;
}

export function setAttr(el: HTMLElement, name: string, value: string): void {
  if (typeof el.setAttribute === 'function') {
    el.setAttribute(name, value);
  }
}

export function removeAttr(el: HTMLElement, name: string): void {
  if (typeof el.removeAttribute === 'function') {
    el.removeAttribute(name);
  }
}

export function setInputIgnore(el: HTMLElement): void {
  el.dataset.inputIgnore = 'true';
  setAttr(el, INPUT_IGNORE_ATTR, 'true');
}

export function clearInputIgnore(el: HTMLElement): void {
  delete el.dataset.inputIgnore;
  removeAttr(el, INPUT_IGNORE_ATTR);
}

export function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function clearTimer(id: ReturnType<typeof setTimeout> | null): null {
  if (id !== null) clearTimeout(id);
  return null;
}

export function quantizeDistanceKey(safeDistM: number): number {
  return safeDistM >= 1000 ? 100000 + Math.round(safeDistM * 0.1) : Math.floor(safeDistM);
}

export function addLabeledValue<K extends 'span' | 'div'>(
  doc: Document,
  parent: HTMLElement,
  rowClass: string,
  childTag: K,
  keyClass: string,
  valClass: string,
  label: string,
  initialValue: string,
): HTMLElementTagNameMap[K] {
  const row = createEl(doc, 'div', rowClass);
  const val = createEl(doc, childTag, valClass, initialValue);
  row.append(createEl(doc, childTag, keyClass, label), val);
  parent.appendChild(row);
  return val;
}

export function appendCorners(
  doc: Document,
  parent: HTMLElement,
  base: string,
  svgHtml: string,
): HTMLSpanElement {
  let tl!: HTMLSpanElement;
  for (const s of ['tl', 'tr', 'bl', 'br']) {
    const el = createHtmlEl(doc, 'span', `${base} ${base}-${s} sg-corner-${s}`, svgHtml, true);
    if (s === 'tl') tl = el;
    parent.appendChild(el);
  }
  return tl;
}

export interface SegmentedButtonOption<T> {
  readonly value: T;
  readonly label: string;
  readonly dataKey?: string;
  readonly dataValue?: string;
  readonly className?: string;
  readonly active?: boolean;
}

export interface SegmentedButtonHandle<T> {
  readonly value: T;
  readonly btn: HTMLButtonElement;
  readonly handler: () => void;
}

export function createSegmentedButtonGroup<T>(
  doc: Document,
  container: HTMLElement,
  baseClass: string,
  options: ReadonlyArray<SegmentedButtonOption<T>>,
  onSelect: (value: T) => void,
): SegmentedButtonHandle<T>[] {
  const handles: SegmentedButtonHandle<T>[] = [];
  for (let i = 0; i < options.length; i++) {
    const opt = options[i]!;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = opt.className ? `${baseClass} ${opt.className}` : baseClass;
    if (opt.dataKey && opt.dataValue !== undefined) {
      btn.dataset[opt.dataKey] = opt.dataValue;
    }
    const activeStr = String(Boolean(opt.active));
    btn.dataset.active = activeStr;
    setAttr(btn, 'aria-pressed', activeStr);
    btn.textContent = opt.label;
    const handler = (): void => {
      btn.blur?.();
      onSelect(opt.value);
    };
    btn.addEventListener('click', handler);
    handles.push({ value: opt.value, btn, handler });
    container.appendChild(btn);
  }
  return handles;
}

export function disposeSegmentedButtons<T>(handles: SegmentedButtonHandle<T>[]): void {
  for (let i = 0; i < handles.length; i++) {
    const entry = handles[i]!;
    entry.btn.removeEventListener('click', entry.handler);
  }
  handles.length = 0;
}

type DocumentFullscreenExt = Document & {
  fullscreenEnabled?: boolean;
  fullscreenElement?: Element | null;
  exitFullscreen?: () => Promise<void>;
};

/**
 * Returns true when the current browser/document supports element fullscreen
 * (e.g. desktop/Android browsers, returning false on iOS Safari).
 */
export function isFullscreenSupported(doc: Document): boolean {
  const root = (doc as { documentElement?: { requestFullscreen?: unknown } }).documentElement;
  return Boolean(
    (doc as DocumentFullscreenExt).fullscreenEnabled &&
      root &&
      typeof root.requestFullscreen === 'function',
  );
}

export function isDocumentFullscreen(doc: Document): boolean {
  return Boolean((doc as DocumentFullscreenExt).fullscreenElement);
}

export function toggleDocumentFullscreen(doc: Document): void {
  const fsDoc = doc as DocumentFullscreenExt;
  const root = doc.documentElement as (HTMLElement & {
    requestFullscreen?: () => Promise<void>;
  }) | null;
  if (fsDoc.fullscreenElement) {
    if (typeof fsDoc.exitFullscreen === 'function') {
      void Promise.resolve(fsDoc.exitFullscreen()).catch(() => {});
    }
  } else if (root && typeof root.requestFullscreen === 'function') {
    void Promise.resolve(root.requestFullscreen()).catch(() => {});
  }
}
