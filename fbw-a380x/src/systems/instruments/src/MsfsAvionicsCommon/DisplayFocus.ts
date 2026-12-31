// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { EventBus, MappedSubject, Subscribable, Subscription } from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { Key, KeyEvents, KeyUse, publishKey, usesKey } from './KeyEvents';
import { SimKeyboardFocus } from './SimKeyboardFocus';

export type DisplayName = 'MFD' | 'ND' | 'MAILBOX' | 'OIT';

export type FocusDisplay = `${DisplayName}${EfisSide}`;

export enum InteractionMode {
  KeyboardOn,
  KeyboardOff,
}

export interface DisplayFocusEvents {
  display_focus: FocusDisplay;
  display_press: FocusDisplay;
}

export function focusedWithin(root: Node): HTMLElement | null {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && root.contains(focused) ? focused : null;
}

export function discardEdit(bus: EventBus, side: EfisSide, root: Node): void {
  const focused = focusedWithin(root);
  if (focused) {
    publishKey(bus, side, Key.Esc, null); // ESC discards the entry, but a blur validates it.
    focused.blur();
  }
}

function hiddenWithin(widget: HTMLElement, display: HTMLElement): boolean {
  for (let node: HTMLElement | null = widget; node && node !== display; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') {
      return true;
    }
  }
  return getComputedStyle(widget).visibility !== 'visible' && getComputedStyle(display).visibility === 'visible';
}

interface KeyWidget {
  readonly uses: Subscribable<readonly KeyUse[]>;
  readonly defaultValue?: () => unknown;
}

/** Limits edits to one display at a time and gates PC keyboard input. */
export class DisplayFocus {
  // Widgets find their display by containment, as both MFDs share one document.
  private static readonly displays = new Set<DisplayFocus>();

  private static readonly widgets = new WeakMap<Element, KeyWidget>();

  public static of(element: Element): DisplayFocus | undefined {
    return Array.from(DisplayFocus.displays).find((display) => display.element.contains(element) && display.operates());
  }

  public static setKeyUses(
    element: Element,
    uses: Subscribable<readonly KeyUse[]>,
    defaultValue?: () => unknown,
  ): void {
    DisplayFocus.widgets.set(element, { uses, defaultValue });
  }

  public static focus(element: HTMLElement): void {
    // Claim first, or the other MFD's blur would validate its entry.
    DisplayFocus.of(element)?.claim();
    if (element.hasAttribute('tabindex')) {
      element.focus();
      return;
    }

    element.tabIndex = -1;
    element.focus();
    if (document.activeElement !== element) {
      element.removeAttribute('tabindex');
      return;
    }
    const onBlur = (): void => {
      element.removeEventListener('blur', onBlur);
      element.removeAttribute('tabindex');
    };
    element.addEventListener('blur', onBlur);
  }

  public static forget(element: Element): void {
    for (const display of DisplayFocus.displays) {
      if (display.focusedWidget?.element === element) {
        display.stopServing();
      }
    }
  }

  private readonly name: FocusDisplay;

  private focusedDisplay: FocusDisplay | null = null;

  private focusedWidget: {
    readonly element: Element;
    readonly uses: Subscribable<readonly KeyUse[]>;
    readonly end: () => void;
  } | null = null;

  private readonly hiddenWatch = new MutationObserver(() => {
    const focused = focusedWithin(this.element);
    if (focused && hiddenWithin(focused, this.element)) {
      this.release();
    }
  });

  private readonly subs: Subscription[];

  constructor(
    private readonly bus: EventBus,
    display: DisplayName,
    public readonly side: EfisSide,
    private readonly element: HTMLElement,
    private readonly interactionMode: Subscribable<InteractionMode>,
    /** Whether a press is this pilot's, as both pilots reach the SD mailbox. */
    private readonly ownsPress: () => boolean = () => true,
    /** Whether this pilot operates the display, which the SD mailbox shares. */
    private readonly operates: () => boolean = () => true,
  ) {
    this.name = `${display}${side}`;

    const sub = bus.getSubscriber<DisplayFocusEvents & KeyEvents>();
    this.subs = [
      // Keyboard keys renew the capture, but a display's own ESC does not.
      sub.on(`key_source_${side}`).handle((source) => {
        if (source !== null) {
          SimKeyboardFocus.extend(element);
        }
      }),
      sub.on('display_focus').handle((focused) => {
        this.focusedDisplay = focused;
        if (focused !== this.name) {
          this.release();
        }
      }),
      sub.on('display_press').handle((pressed) => {
        if (pressed !== this.name && pressed.endsWith(this.side)) {
          this.release();
        }
      }),
    ];

    element.addEventListener('mousedown', this.onPress); // Bubble phase skips presses the CCD OFF overlay cancels.
    element.addEventListener('focus', this.onFocus, true);
    element.addEventListener('blur', this.onBlur, true);
    DisplayFocus.displays.add(this);
  }

  public claim(): void {
    if (this.focusedDisplay !== this.name) {
      this.bus.getPublisher<DisplayFocusEvents>().pub('display_focus', this.name, true, false);
    }
  }

  public press(): void {
    this.bus.getPublisher<DisplayFocusEvents>().pub('display_press', this.name, true, false);
  }

  public release(): void {
    if (this.operates()) {
      discardEdit(this.bus, this.side, this.element);
    }
  }

  public focusedWidgetUses(key: string): boolean {
    return this.focusedWidget !== null && usesKey(this.focusedWidget.uses.get(), key);
  }

  public takeKey(element: Element, key: string): boolean {
    return (
      this.focusedWidget?.element === element &&
      this.interactionMode.get() === InteractionMode.KeyboardOn &&
      this.focusedWidgetUses(key)
    );
  }

  public destroy(): void {
    this.stopServing();
    this.subs.forEach((sub) => sub.destroy());
    this.element.removeEventListener('mousedown', this.onPress);
    this.element.removeEventListener('focus', this.onFocus, true);
    this.element.removeEventListener('blur', this.onBlur, true);
    this.hiddenWatch.disconnect();
    DisplayFocus.displays.delete(this);
  }

  private readonly onPress = (e: MouseEvent): void => {
    if (!this.ownsPress()) {
      return;
    }

    if (this.otherHasFocus()) {
      e.preventDefault(); // Only focus on an input field ends the other MFD's edit.
    }

    this.press();
  };

  private readonly onFocus = (e: FocusEvent): void => {
    this.hiddenWatch.disconnect();
    for (let node = e.target as Element | null; node && node !== this.element; node = node.parentElement) {
      this.hiddenWatch.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    this.stopServing();
    if (e.target instanceof Element) {
      this.serve(e.target);
    }
  };

  private readonly onBlur = (): void => {
    this.hiddenWatch.disconnect();
    this.stopServing();
  };

  private serve(element: Element): void {
    const widget = DisplayFocus.widgets.get(element);
    if (!widget) {
      return;
    }

    const id = `DisplayFocus-${Utils.generateGUID()}`;
    const typing = MappedSubject.create(
      ([uses, mode]) => mode === InteractionMode.KeyboardOn && uses.includes(KeyUse.Entry),
      widget.uses,
      this.interactionMode,
    );
    const capture = typing.sub((takes) => {
      if (takes) {
        SimKeyboardFocus.focus(id, widget.defaultValue?.() ?? '', element);
      } else {
        SimKeyboardFocus.unfocus(id);
      }
    }, true);
    this.focusedWidget = {
      element,
      uses: widget.uses,
      end: () => {
        capture.destroy();
        typing.destroy();
        SimKeyboardFocus.unfocus(id);
      },
    };
  }

  private stopServing(): void {
    this.focusedWidget?.end();
    this.focusedWidget = null;
  }

  private otherHasFocus(): boolean {
    const focused = document.activeElement;
    return focused !== null && focused !== document.body && !this.element.contains(focused);
  }
}
