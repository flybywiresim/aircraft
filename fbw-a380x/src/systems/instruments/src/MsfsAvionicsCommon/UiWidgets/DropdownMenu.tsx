//  Copyright (c) 2024-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ArraySubject,
  ComponentProps,
  Consumer,
  DisplayComponent,
  FSComponent,
  MappedSubject,
  MutableSubscribable,
  Subject,
  Subscribable,
  SubscribableArray,
  SubscribableMapFunctions,
  SubscribableUtils,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { DropdownListNavigation } from './DropdownListNavigation';
import { InputField } from './InputField';
import { announceValidated } from './CursorNavigation';
import { DisplayFocus, InteractionMode } from '../providers/DisplayFocus';
import { DropdownFieldFormat } from '../../MFD/pages/common/DataEntryFormats';

interface DropdownMenuProps extends ComponentProps {
  values: SubscribableArray<string>;
  selectedIndex: Subscribable<number | null> | MutableSubscribable<number | null>;
  freeTextAllowed?: boolean;
  idPrefix: string;
  /** If defined, this component does not update the selectedIndex prop by itself, but rather calls this method. */
  onModified?: (newSelectedIndex: number | null, freeTextEntry: string) => void;
  inactive?: Subscribable<boolean>;
  disabled?: Subscribable<boolean>;
  containerStyle?: string;
  alignLabels?: 'flex-start' | 'center' | 'flex-end' | Subscribable<'flex-start' | 'center' | 'flex-end'>;
  /** Defined by the width of the component */
  numberOfDigitsForInputField?: number;
  tmpyActive?: Subscribable<boolean>;
  /** Keys for this side, from every input method */
  hEventConsumer: Consumer<string>;
  /** When the keyboard is switched off, fields do not capture the PC keyboard from MSFS */
  interactionMode: Subscribable<InteractionMode>;

  /**
   * Indicates whether the user is allowed to type a dropdown value rather than selecting from the list.
   */
  keyboardEntryAllowed?: boolean;

  /** Callback invoked when a text entry is not in the list of values. */
  errorOnNotInList?: () => void;
}

/*
 * Dropdown menu with optional free text entry (with black background, and cyan font color)
 */
export class DropdownMenu extends DisplayComponent<DropdownMenuProps> {
  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  private readonly subs = [] as Subscription[];

  private listNavigation?: DropdownListNavigation;

  private readonly topRef = FSComponent.createRef<HTMLDivElement>();

  private readonly dropdownSelectorRef = FSComponent.createRef<HTMLDivElement>();

  private readonly dropdownMenuRef = FSComponent.createRef<HTMLDivElement>();

  private readonly dropdownIsOpened = Subject.create(false);

  private readonly dropdownMenuDisplay = this.dropdownIsOpened.map((opened) => (opened ? 'block' : 'none'));

  private readonly inputFieldRef = FSComponent.createRef<InputField<string>>();

  private readonly inputFieldValue = Subject.create<string | null>('');

  private readonly inactive = SubscribableUtils.toSubscribable(this.props.inactive ?? Subject.create(false), true);

  private readonly disabled = SubscribableUtils.toSubscribable(this.props.disabled ?? Subject.create(false), true);

  private readonly tmpyActive = SubscribableUtils.toSubscribable(this.props.tmpyActive ?? Subject.create(false), true);

  private readonly disabledWhenActive = MappedSubject.create(
    ([inactive, disabled]) => !inactive && disabled,
    this.inactive,
    this.disabled,
  );

  private readonly readOnly = MappedSubject.create(SubscribableMapFunctions.or(), this.inactive, this.disabled);

  private readonly typingAllowed = this.props.keyboardEntryAllowed || this.props.freeTextAllowed;

  private readonly dropdownArrowFill = this.disabled.map((isDisabled) => (isDisabled ? 'gray' : 'white'));

  private readonly renderedDropdownOptions = ArraySubject.create<string>();

  private renderedDropdownOptionsIndices: number[] = [];

  private readonly alignTextSub: Subscribable<'flex-start' | 'center' | 'flex-end'> = SubscribableUtils.toSubscribable(
    this.props.alignLabels ?? 'center',
    true,
  );

  private readonly alignStyle = this.alignTextSub.map((it) => `justify-content: ${it};`);

  private onClick(i: number) {
    const index = this.renderedDropdownOptionsIndices[i];
    // A selection of the current value repeats its effect, such as a page change or a waypoint insertion
    const unchanged =
      index === this.props.selectedIndex.get() && this.inputFieldValue.get() === this.props.values.get(index);
    if (this.readOnly.get() || unchanged) {
      return;
    }

    if (this.props.onModified) {
      this.props.onModified(index, '');
    } else if (SubscribableUtils.isMutableSubscribable(this.props.selectedIndex)) {
      this.props.selectedIndex.set(index);
    }
  }

  private onFieldSubmit(text: string) {
    if (!this.readOnly.get()) {
      let error = false;

      if (this.typingAllowed) {
        if (
          text.length > 0 &&
          this.props.errorOnNotInList !== undefined &&
          !this.props.values.getArray().includes(text)
        ) {
          this.props.errorOnNotInList();
          error = true;
        }
      }
      if (!error) {
        if (this.props.onModified !== undefined) {
          this.props.onModified(-1, text); // selected index of -1 marks free text entry
        }
      }

      this.inputFieldValue.set(error ? this.props.values.get(this.props.selectedIndex.get() ?? 0) : text);
      this.dropdownIsOpened.set(false);

      if (error) {
        // The error fails the field's validation, so that ENT leaves the KCCU cursor on the rejected entry
        throw new Error('Entry not in list');
      }
    }
  }

  private filterList(text: string) {
    const arr = this.props.values.getArray();
    this.renderedDropdownOptionsIndices = arr.map((_, idx) => idx).filter((_, idx) => arr[idx].startsWith(text));
    this.renderedDropdownOptions.set(arr.filter((val) => val.startsWith(text)));
  }

  public forceLabel(label: string) {
    this.inputFieldValue.set(label);
  }

  onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    this.subs.push(
      this.renderedDropdownOptions.sub((_, __, ___, array) => {
        // Re-draw all options
        while (this.dropdownMenuRef.instance.firstChild) {
          this.dropdownMenuRef.instance.removeChild(this.dropdownMenuRef.instance.firstChild);
        }
        array.forEach((el, idx) => {
          const n: VNode = (
            <span
              id={`${this.props.idPrefix}_${idx}`}
              class="mfd-dropdown-menu-element"
              style={`text-align: ${this.alignTextSub.get()};`}
            >
              {el}
            </span>
          );
          FSComponent.render(n, this.dropdownMenuRef.instance);
        }, this);
      }),
    );

    this.subs.push(
      this.props.values.sub((_, __, ___, array) => {
        const selIdx = this.props.selectedIndex.get();
        if (selIdx !== undefined && selIdx !== null) {
          this.inputFieldValue.set(array[selIdx]);
        } else {
          this.inputFieldValue.set('');
        }
        this.renderedDropdownOptionsIndices = array.map((_, idx) => idx);
        this.renderedDropdownOptions.set(array);
      }, true),
    );

    this.subs.push(
      this.props.selectedIndex.sub((value) => {
        this.inputFieldValue.set(value !== null && this.props.values.get(value) ? this.props.values.get(value) : null);
      }),
    );

    const textInput = this.inputFieldRef.instance.textInputRef.instance;
    textInput.addEventListener('focus', this.openHandler);
    textInput.addEventListener('blur', this.closeKeepingEntryHandler);

    this.dropdownSelectorRef.instance.addEventListener('click', this.onOpenCloseClickHandler);

    this.subs.push(
      this.dropdownIsOpened.sub((opened) => {
        if (opened) {
          DisplayFocus.focus(this.inputFieldRef.instance.textInputRef.instance);
          this.inputFieldRef.instance.onFocus();
        } else {
          this.inputFieldRef.instance.textInputRef.instance.blur();
          this.inputFieldRef.instance.onBlur(false);
          if (this.renderedDropdownOptions.length !== this.props.values.length) {
            this.filterList('');
          }
        }
      }),
    );

    this.subs.push(this.dropdownArrowFill, this.disabledWhenActive, this.readOnly);

    this.listNavigation = new DropdownListNavigation(
      this.dropdownIsOpened,
      this.topRef.instance,
      this.dropdownMenuRef.instance,
      (index) => {
        this.onClick(index);
        // A selected option completes the entry, as a validated field entry does
        announceValidated(this.inputFieldRef.instance.textInputRef.instance, true);
      },
      {
        close: () => this.closeKeepingEntry(),
        highlightOnOpen: () => this.renderedDropdownOptionsIndices.indexOf(this.props.selectedIndex.get() ?? -1),
        canOpen: () => !this.readOnly.get(),
      },
    );

    this.subs.push(
      this.readOnly.sub((readOnly) => {
        if (readOnly) {
          this.dropdownIsOpened.set(false);
        }
      }),
    );
  }

  private open() {
    if (!this.readOnly.get()) {
      this.dropdownIsOpened.set(true);
    }
  }

  private openHandler = this.open.bind(this);

  private closeKeepingEntry() {
    if (this.dropdownIsOpened.get()) {
      if (this.inputFieldValue.get() === '') {
        this.inputFieldValue.set(null);
      }
      announceValidated(this.inputFieldRef.instance.textInputRef.instance, this.inputFieldRef.instance.onBlur());
      this.dropdownIsOpened.set(false);
    }
  }

  private closeKeepingEntryHandler = this.closeKeepingEntry.bind(this);

  private onOpenCloseClick() {
    if (this.dropdownIsOpened.get()) {
      this.closeKeepingEntry();
    } else {
      this.open();
    }
  }

  private onOpenCloseClickHandler = this.onOpenCloseClick.bind(this);

  public destroy(): void {
    // Destroy all subscriptions to remove all references to this instance.
    this.listNavigation?.destroy();
    this.subs.forEach((x) => x.destroy());
    this.alignStyle.destroy();

    const textInput = this.inputFieldRef.getOrDefault()?.textInputRef.getOrDefault();
    textInput?.removeEventListener('focus', this.openHandler);
    textInput?.removeEventListener('blur', this.closeKeepingEntryHandler);

    this.dropdownSelectorRef.getOrDefault()?.removeEventListener('click', this.onOpenCloseClickHandler);

    this.renderedDropdownOptions.clear();
    this.inputFieldRef.getOrDefault()?.destroy();

    super.destroy();
  }

  render(): VNode {
    return (
      <div class="mfd-dropdown-container" ref={this.topRef} style={this.props.containerStyle}>
        <div
          ref={this.dropdownSelectorRef}
          class={{
            'mfd-dropdown-outer': true,
            'kccu-list': true,
            inactive: this.inactive,
            disabled: this.disabledWhenActive,
          }}
        >
          <div
            class={{
              'mfd-dropdown-inner': true,
              inactive: this.inactive,
              disabled: this.disabledWhenActive,
            }}
            style={this.alignStyle}
          >
            <InputField<string>
              ref={this.inputFieldRef}
              dataEntryFormat={new DropdownFieldFormat(this.props.numberOfDigitsForInputField ?? 6)}
              value={this.inputFieldValue}
              containerStyle="border: 2px inset transparent"
              alignText={this.props.alignLabels}
              freeText={this.props.freeTextAllowed}
              onModified={(text) => this.onFieldSubmit(text ?? '')}
              onInput={(text) => this.filterList(text)}
              onKey={(key) => (this.listNavigation?.handleKey(key) ?? false) || !this.typingAllowed}
              inactive={this.inactive}
              disabled={this.disabled}
              handleFocusBlurExternally
              tmpyActive={this.tmpyActive}
              hEventConsumer={this.props.hEventConsumer}
              interactionMode={this.props.interactionMode}
              errorHandler={() => {}}
            />
          </div>
          <div
            class={{
              'mfd-dropdown-arrow': true,
              inactive: this.inactive,
              disabled: this.disabledWhenActive,
            }}
          >
            <svg height="15" width="15">
              <polygon points="0,0 15,0 7.5,15" style={{ fill: this.dropdownArrowFill }} />
            </svg>
          </div>
        </div>
        <div ref={this.dropdownMenuRef} class="mfd-dropdown-menu" style={{ display: this.dropdownMenuDisplay }} />
      </div>
    );
  }
}
