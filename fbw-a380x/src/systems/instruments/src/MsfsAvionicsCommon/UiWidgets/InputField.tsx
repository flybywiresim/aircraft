// @ts-strict-ignore
//  Copyright (c) 2024-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ComponentProps,
  Consumer,
  FSComponent,
  LifecycleComponent,
  MappedSubject,
  MutableSubscribable,
  Subject,
  Subscribable,
  SubscribableMapFunctions,
  SubscribableUtils,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { DataEntryFormat } from '../../MFD/pages/common/DataEntryFormats';
import { A380FmsError } from '../../MFD/shared/A380FmsError';
import { FmsError, FmsErrorType } from '@fmgc/FmsError';
import { Key } from '../providers/KeyBus';
import { DisplayFocus, InteractionMode } from '../providers/DisplayFocus';
import { SimKeyboardFocus } from '../providers/SimKeyboardFocus';
import { announceValidated } from './CursorNavigation';

export interface InputFieldProps<T, U = T, S = T extends U ? true : false> extends ComponentProps {
  dataEntryFormat: DataEntryFormat<T, U>;
  /** Renders empty values with orange rectangles */
  mandatory?: Subscribable<boolean> | boolean;
  /** If inactive, will be rendered as static value */
  inactive?: Subscribable<boolean> | boolean;
  /** Whether value can be set (if disabled, rendered as input field but greyed out)  */
  disabled?: Subscribable<boolean> | boolean;
  /** Whether field can be cleared by user */
  canBeCleared?: Subscribable<boolean> | boolean;
  /** Value will be displayed in smaller font, if not entered by pilot (i.e. computed) */
  enteredByPilot?: Subscribable<boolean>;
  freeText?: boolean;
  modifyValue?: S;
  /** If defined, this component does not update the value prop, but rather calls this method. */
  onModified?: (newValue: U | null) => void | Promise<unknown>;
  /** Called for every character that is being typed */
  onInput?: (newValue: string) => void;
  /** Receives every key first, whether or not the field is focused. Returns true if the key was handled. */
  onKey?: (key: string) => boolean;
  /**
   * Function which modifies data within flight plan. Called during validation phase, after data entry format has been checked
   * @param newValue to be validated
   * @returns whether validation was successful. If nothing is returned, success is assumed
   */
  dataHandlerDuringValidation?: (newValue: U | null, oldValue?: T | null) => Promise<boolean | void>;
  errorHandler: (error: A380FmsError) => void;
  handleFocusBlurExternally?: boolean;
  containerStyle?: string;
  alignText?: 'flex-start' | 'center' | 'flex-end' | Subscribable<'flex-start' | 'center' | 'flex-end'>;
  /** Whether the temporary flight plan is active and should color this field yellow */
  tmpyActive?: Subscribable<boolean>;
  /** Keys for this side, from every input method */
  hEventConsumer: Consumer<string>;
  /** When the keyboard is switched off, fields do not capture the PC keyboard from MSFS */
  interactionMode: Subscribable<InteractionMode>;

  /** Additional class */
  class?: string;

  /** Used for OIT, where placeholders are [] for mandatory fields */
  overrideEmptyMandatoryPlaceholder?: string;
  // inViewEvent?: Consumer<boolean>; // Consider activating when we have a larger collision mesh for the screens

  /* Whether to display the unit in a larger font size */
  bigUnit?: boolean;

  /** If true, text is rendered as white when input field is inactive, otherwise as green */
  whiteInactive?: Subscribable<boolean>;
}

export type ConditionalInputFieldProps<T, U, S extends boolean> = S extends true
  ? InputFieldProps<T, U> & {
      value: MutableSubscribable<T | null>;
    }
  : InputFieldProps<T, U> & {
      readonlyValue: Subscribable<T | null>;
    };

/**
 * Input field for text or numbers
 */
export class InputField<
  T,
  U = T,
  S extends U extends T ? boolean : false = U extends T ? true : false,
> extends LifecycleComponent<ConditionalInputFieldProps<T, U, S>> {
  private static readonly MAX_CHARACTERS_FREE_TEXT = 24;

  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  private readonly subs = [] as Subscription[];

  private readonly guid = `InputField-${Utils.generateGUID()}`;

  public readonly topRef = FSComponent.createRef<HTMLDivElement>();

  public readonly containerRef = FSComponent.createRef<HTMLDivElement>();

  private readonly spanningDivRef = FSComponent.createRef<HTMLDivElement>();

  public readonly textInputRef = FSComponent.createRef<HTMLSpanElement>();

  private readonly caretRef = FSComponent.createRef<HTMLSpanElement>();

  private readonly readValue = 'value' in this.props ? this.props.value : this.props.readonlyValue;

  private readonly leadingUnit = Subject.create<string>('');

  private readonly trailingUnit = Subject.create<string>('');

  private readonly leadingUnitRef = FSComponent.createRef<HTMLSpanElement>();

  private readonly trailingUnitRef = FSComponent.createRef<HTMLSpanElement>();

  private readonly modifiedFieldValue = Subject.create<string | null>(null);

  private readonly isFocused = Subject.create(false);

  // If the pilot switches the keyboard off during an edit, the PC keyboard returns to MSFS, but the edit continues
  private readonly takesPcKeyboard = MappedSubject.create(
    ([focused, mode]) => focused && mode === InteractionMode.KeyboardOn,
    this.isFocused,
    this.props.interactionMode,
  ).withLifecycle(this.defaultLifecycle);

  private readonly isValidating = Subject.create(false);

  private readonly alignTextSub: Subscribable<'flex-start' | 'center' | 'flex-end'> = SubscribableUtils.toSubscribable(
    this.props.alignText ?? 'center',
    true,
  );

  private readonly canOverFlow = this.props.freeText || this.props.dataEntryFormat.maxOverflowDigits !== undefined;

  private isOverFlow = false;

  private readonly mandatory = SubscribableUtils.toSubscribable(this.props.mandatory ?? false, true);

  private readonly inactive = SubscribableUtils.toSubscribable(this.props.inactive ?? false, true);

  private readonly disabled = SubscribableUtils.toSubscribable(this.props.disabled ?? false, true);

  private readonly readOnly = MappedSubject.create(
    SubscribableMapFunctions.or(),
    this.inactive,
    this.disabled,
  ).withLifecycle(this.defaultLifecycle);

  // The KCCU cursor finds editable fields by the disabled class, so the text has the class as well as its container
  private readonly disabledWhenActive = MappedSubject.create(
    ([inactive, disabled]) => !inactive && disabled,
    this.inactive,
    this.disabled,
  ).withLifecycle(this.defaultLifecycle);

  private readonly canBeCleared = SubscribableUtils.toSubscribable(this.props.canBeCleared ?? true, true);

  private readonly unitVisibility = MappedSubject.create(
    ([value, inactive]) => {
      return value === null && inactive ? 'hidden' : 'inherit';
    },
    this.readValue,
    this.inactive,
  ).withLifecycle(this.defaultLifecycle);

  private readonly valueSelected = Subject.create(false);

  private readonly editing = Subject.create(false);

  private onNewValue() {
    // Don't update if field is being edited
    if (this.isFocused.get() || this.isValidating.get()) {
      return;
    }

    // Reset modifiedFieldValue
    if (this.modifiedFieldValue.get() !== null) {
      this.modifiedFieldValue.set(null);
    }
    if (this.readValue.get() !== null) {
      if (this.canOverFlow) {
        // If item was overflowing, check whether overflow is still needed
        this.overflow((this.readValue.get()?.toString().length ?? 0) > this.props.dataEntryFormat.maxDigits);
      }

      if (this.mandatory.get()) {
        this.textInputRef.getOrDefault()?.classList.remove('mandatory');
      }
    } else {
      if (this.mandatory.get()) {
        this.textInputRef.getOrDefault()?.classList.add('mandatory');
      }
    }

    this.updateDisplayElement();
  }

  private updateDisplayElement() {
    // If input was not modified, render props' value
    if (this.modifiedFieldValue.get() == null) {
      if (this.readValue.get() === null) {
        this.populatePlaceholders();
      } else {
        const [formatted, leadingUnit, trailingUnit] = this.props.dataEntryFormat.format(this.readValue.get());
        this.textInputRef.instance.innerText = formatted ?? '';
        this.leadingUnit.set(leadingUnit ?? '');
        this.trailingUnit.set(trailingUnit ?? '');
      }
    } else {
      // Else, render modifiedFieldValue
      const numDigits = this.canOverFlow
        ? this.props.freeText
          ? InputField.MAX_CHARACTERS_FREE_TEXT
          : this.props.dataEntryFormat.maxDigits + this.props.dataEntryFormat.maxOverflowDigits!
        : this.props.dataEntryFormat.maxDigits;

      if ((this.modifiedFieldValue.get()?.length ?? 0) < numDigits || !this.isFocused.get()) {
        this.textInputRef.instance.innerText = this.modifiedFieldValue.get() ?? '';
        this.caretRef.instance.innerText = '';
      } else {
        this.textInputRef.instance.innerText = this.modifiedFieldValue.get()?.slice(0, numDigits - 1) ?? '';
        this.caretRef.instance.innerText = this.modifiedFieldValue.get()?.slice(numDigits - 1, numDigits) ?? '';
      }
    }
  }

  // Called when the input field changes
  private onInput() {
    if (this.canOverFlow && this.modifiedFieldValue.get()?.length === this.props.dataEntryFormat.maxDigits) {
      this.overflow(true);
    }

    if (this.props.onInput) {
      this.props.onInput(this.modifiedFieldValue.get() ?? '');
    }
  }

  public overflow(overflow: boolean) {
    if (this.topRef.getOrDefault() && this.containerRef.getOrDefault()) {
      if (overflow) {
        this.topRef.instance.classList.add('overflow');
        this.containerRef.instance.classList.add('overflow');
        this.containerRef.instance.style.width = InputField.calculateWidthForDigits(
          this.props.freeText
            ? InputField.MAX_CHARACTERS_FREE_TEXT
            : this.props.dataEntryFormat.maxOverflowDigits! +
                this.props.dataEntryFormat.maxDigits +
                (this.props.dataEntryFormat.unit?.length ?? 0) +
                1, // Always a space for one extra character is displayed
        );
        this.isOverFlow = true;
      } else {
        this.topRef.instance.classList.remove('overflow');
        this.containerRef.instance.classList.remove('overflow');
        this.containerRef.instance.style.width = '';
        this.isOverFlow = false;

        if (this.props.containerStyle) {
          this.containerRef.instance.setAttribute('style', this.props.containerStyle);
        }
      }
    }
  }

  private handleBackspace() {
    this.valueSelected.set(false);
    if (this.modifiedFieldValue.get() === null) {
      this.modifiedFieldValue.set('');
    } else if (this.modifiedFieldValue.get()?.length === 0) {
      // Do nothing
    } else {
      this.modifiedFieldValue.set(this.modifiedFieldValue.get()?.slice(0, -1) ?? '');
    }

    this.onInput();
  }

  private handleKeyInput = (key: string) => {
    const entry = this.modifiedFieldValue.get() ?? '';
    if (
      entry.length < this.props.dataEntryFormat.maxDigits ||
      (this.canOverFlow &&
        entry.length <
          (this.props.freeText
            ? InputField.MAX_CHARACTERS_FREE_TEXT
            : this.props.dataEntryFormat.maxOverflowDigits! + this.props.dataEntryFormat.maxDigits))
    ) {
      this.setEntry(`${entry}${key}`);
    } else {
      this.onInput();
    }
  };

  private async incrementEntry(direction: 1 | -1): Promise<void> {
    const format = this.props.dataEntryFormat;
    if (!format.increment) {
      return;
    }

    const entry = this.modifiedFieldValue.get();
    const value = entry === null ? this.readValue.get() : await format.parse(entry).catch(() => null);
    if (value === null) {
      return;
    }

    const [text] = format.format(format.increment(value as T, direction));
    if (text !== null && (await format.parse(text).catch(() => null)) !== null) {
      this.setEntry(text);
    }
  }

  private setEntry(entry: string): void {
    this.valueSelected.set(false);
    this.spanningDivRef.instance.style.justifyContent = 'flex-start';
    this.modifiedFieldValue.set(entry);
    this.caretRef.instance.style.display = 'inline';
    this.onInput();
  }

  private endEdit(validate: boolean): Promise<boolean> {
    if (!this.isFocused.get()) {
      return Promise.resolve(false);
    }

    // The edit ends before the blur, so that the blur listener does not end it again
    const validated = this.onBlur(validate);
    if (!this.props.handleFocusBlurExternally) {
      this.textInputRef.instance.blur();
    }
    return validated;
  }

  private toggleSign() {
    this.valueSelected.set(false);
    const val = this.modifiedFieldValue.get();
    if (val && val.substring(0, 1) === '+') {
      this.modifiedFieldValue.set(`-${val.substring(1)}`);
    } else if (val && val.substring(0, 1) === '-') {
      this.modifiedFieldValue.set(`+${val.substring(1)}`);
    } else {
      this.modifiedFieldValue.set(`-${this.modifiedFieldValue.get() ?? ''}`);
    }
  }

  public onFocus() {
    if (this.isValidating.get()) {
      // A field that validates an entry cannot start an edit, so it does not retain the focus
      this.textInputRef.instance.blur();
    } else if (!this.isFocused.get() && !this.readOnly.get()) {
      DisplayFocus.of(this.textInputRef.instance)?.claim();
      this.isFocused.set(true);
      this.valueSelected.set(true);
      this.editing.set(true);
      if (this.mandatory.get()) {
        this.textInputRef.instance.classList.remove('mandatory');
      }
      this.modifiedFieldValue.set(null);
      this.spanningDivRef.instance.style.justifyContent = this.alignTextSub.get();
      this.updateDisplayElement();
    }
  }

  private onFocusHandler = this.onFocus.bind(this);

  // A blur validates only typed text, because a validated computed value becomes a pilot entry
  private onBlurHandler = () => this.onBlur(this.modifiedFieldValue.get() !== null);

  /** Ends the edit. Returns whether the entry was validated. */
  public async onBlur(validateAndUpdate: boolean = true): Promise<boolean> {
    let validated = false;
    if (this.isFocused.get()) {
      this.isFocused.set(false);
      this.valueSelected.set(false);
      this.caretRef.instance.style.display = 'none';
      this.updateDisplayElement();

      if (validateAndUpdate && !this.readOnly.get()) {
        if (this.modifiedFieldValue.get() == null && this.readValue.get() !== null) {
          // Enter is pressed after no modification
          const [formatted] = this.props.dataEntryFormat.format(this.readValue.get());
          validated = await this.validateAndUpdate(formatted ?? '');
        } else {
          validated = await this.validateAndUpdate(this.modifiedFieldValue.get() ?? '');
        }
      } else {
        this.modifiedFieldValue.set(null);
      }

      if (this.isOverFlow) {
        this.overflow(false);
      }

      // Restore mandatory class for correct coloring of dot (e.g. non-placeholders)
      if (this.readValue.get() === null && this.mandatory.get()) {
        this.textInputRef.instance.classList.add('mandatory');
      }

      this.spanningDivRef.instance.style.justifyContent = this.alignTextSub.get();
      this.editing.set(false);
    }
    return validated;
  }

  private populatePlaceholders() {
    const [formatted, unitLeading, unitTrailing] = this.props.dataEntryFormat.format(null);
    this.leadingUnit.set(unitLeading ?? '');
    this.trailingUnit.set(unitTrailing ?? '');

    if (this.mandatory.get() && !this.readOnly.get()) {
      this.textInputRef.instance.innerHTML =
        formatted?.replace(/-/gi, this.props.overrideEmptyMandatoryPlaceholder ?? '\u25AF') ?? '';
    } else {
      this.textInputRef.instance.innerText = formatted ?? '';
    }
  }

  private async validateAndUpdate(input: string) {
    this.isValidating.set(true);
    let newValue = null;
    let updateWasSuccessful = true;
    const oldValue = this.readValue.get();
    let valueChanged = false;
    try {
      newValue = await this.props.dataEntryFormat.parse(input);
      valueChanged = newValue !== oldValue;
      if (valueChanged && newValue === null && !this.canBeCleared.get()) {
        throw new FmsError(FmsErrorType.NotAllowed);
      }
    } catch (msg: unknown) {
      updateWasSuccessful = false;
      if (msg instanceof FmsError && this.props.errorHandler) {
        this.props.errorHandler(msg);
        newValue = oldValue;
      }
    }

    if (updateWasSuccessful && valueChanged) {
      const artificialWaitingTime = new Promise((resolve) => setTimeout(resolve, 500));
      if (this.props.dataHandlerDuringValidation) {
        try {
          const realWaitingTime = this.props.dataHandlerDuringValidation(newValue, oldValue);
          const [validation] = await Promise.all([realWaitingTime, artificialWaitingTime]);

          if (validation === false) {
            updateWasSuccessful = false;
          }
        } catch {
          updateWasSuccessful = false;
          await artificialWaitingTime;
        }
      } else {
        await artificialWaitingTime;
      }
      if (this.props.onModified) {
        try {
          await this.props.onModified(newValue);
        } catch (msg: unknown) {
          if (msg instanceof FmsError && this.props.errorHandler) {
            this.props.errorHandler(msg);
          }
          updateWasSuccessful = false;
        }
      } else if ('value' in this.props && SubscribableUtils.isMutableSubscribable(this.props.value)) {
        // If we have `value` in props, we know U extends T

        this.props.value.set(newValue as T);
      } else if (!this.props.dataHandlerDuringValidation) {
        console.error(
          'InputField: this.props.value not of type Subject, and no onModified handler or dataHandlerDuringValidation was defined',
        );
      }
    }

    this.modifiedFieldValue.set(null);
    this.isValidating.set(false);
    return updateWasSuccessful;
  }

  private onFocusTextInput() {
    // A read-only field does not receive the focus, because the focus ends any edit on another display
    if (!this.readOnly.get()) {
      DisplayFocus.focus(this.textInputRef.instance);
    }
  }

  private onFocusTextInputHandler = this.onFocusTextInput.bind(this);

  onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    // Optional props
    if (this.props.enteredByPilot === undefined) {
      this.props.enteredByPilot = Subject.create(true);
    }
    if (this.props.alignText === undefined) {
      this.props.alignText = 'flex-end';
    }
    if (this.props.handleFocusBlurExternally === undefined) {
      this.props.handleFocusBlurExternally = false;
    }
    if (this.props.tmpyActive === undefined) {
      this.props.tmpyActive = Subject.create(false);
    }

    this.spanningDivRef.instance.style.minWidth = InputField.calculateWidthForDigits(
      this.props.dataEntryFormat.maxDigits,
    );

    // Hide caret
    this.caretRef.instance.style.display = 'none';
    this.caretRef.instance.innerText = '';

    // TODO sub leak!
    const onNewValue = this.onNewValue.bind(this);
    this.subs.push(this.readValue.sub(onNewValue, true));
    if (this.props.dataEntryFormat.unitFamily) {
      this.subs.push(this.props.dataEntryFormat.unitFamily.sub(onNewValue));
    }
    this.subs.push(this.modifiedFieldValue.sub(() => this.updateDisplayElement()));
    this.subs.push(
      this.mandatory.sub((val) => {
        if (val && this.readValue.get() === null) {
          this.textInputRef.instance.classList.add('mandatory');
        } else {
          this.textInputRef.instance.classList.remove('mandatory');
        }
        this.updateDisplayElement();
      }, true),
    );

    this.subs.push(
      this.inactive.sub((val) => {
        if (val) {
          this.textInputRef.instance.tabIndex = 0;
        } else {
          if (!this.disabled.get()) {
            this.textInputRef.instance.tabIndex = -1;
          }
        }
        this.updateDisplayElement();
      }, true),
    );

    this.subs.push(
      this.disabled.sub((val) => {
        if (!this.inactive.get()) {
          if (val) {
            this.textInputRef.instance.tabIndex = 0;

            if (this.mandatory.get() && this.readValue.get() === null) {
              this.textInputRef.instance.classList.remove('mandatory');
            }
          } else {
            this.textInputRef.instance.tabIndex = -1;

            if (this.mandatory.get() && this.readValue.get() === null) {
              this.textInputRef.instance.classList.add('mandatory');
            }
          }
        }
        this.updateDisplayElement();
      }, true),
    );

    if (this.props.dataEntryFormat.reFormatTrigger) {
      this.subs.push(this.props.dataEntryFormat.reFormatTrigger.sub(() => this.updateDisplayElement()));
    }

    if (!this.props.handleFocusBlurExternally) {
      this.textInputRef.instance.addEventListener('focus', this.onFocusHandler);
      this.textInputRef.instance.addEventListener('blur', this.onBlurHandler);
      this.spanningDivRef.instance.addEventListener('click', this.onFocusTextInputHandler);
      this.leadingUnitRef.instance.addEventListener('click', this.onFocusTextInputHandler);
      this.trailingUnitRef.instance.addEventListener('click', this.onFocusTextInputHandler);
    }

    this.subs.push(
      this.takesPcKeyboard.sub((takes) => {
        if (takes) {
          SimKeyboardFocus.focus(this.guid, this.readValue.get());
        } else {
          SimKeyboardFocus.unfocus(this.guid);
        }
      }),
    );

    // A field that becomes read-only during an edit ends the edit, so that it receives no keys for other fields
    this.subs.push(
      this.readOnly.sub((readOnly) => {
        if (readOnly) {
          this.endEdit(false);
        }
      }),
    );

    this.props.hEventConsumer
      .handle((key) => {
        if (this.props.onKey?.(key) || !this.isFocused.get()) {
          return;
        }

        switch (key) {
          case Key.ENT:
            announceValidated(this.textInputRef.instance, this.endEdit(true));
            break;
          case Key.ESC:
            this.endEdit(false);
            break;
          case Key.BACKSPACE:
            this.handleBackspace();
            break;
          case Key.PLUSMINUS:
            this.toggleSign();
            break;
          case Key.WHEEL_UP:
          case Key.WHEEL_DOWN:
            this.incrementEntry(key === Key.WHEEL_UP ? 1 : -1);
            break;
          default:
            // Unused keys, such as TAB, leave the value selected
            if (/^[A-Za-z0-9 ./+-]$/.test(key)) {
              this.handleKeyInput(key);
            }
        }
      })
      .withLifecycle(this.defaultLifecycle);

    // preparation for automatic un-focusing if the node isn't in view anymore. Model changes needed FIXME
    /* if (this.props.inViewEvent) {
            this.subs.push(this.props.inViewEvent.whenChanged().handle((inView) =>
            {
                console.warn('inView: ' + inView);
                if (!inView) {
                    this.onBlur();
                }
            }));
        } */
  }

  private static calculateWidthForDigits(digits: number): string {
    // Aspect ratio for font: 2:3 WxH
    return `${Math.round((digits * 27.0) / 1.5)}px`;
  }

  destroy(): void {
    // A field destroyed during an edit releases the PC keyboard immediately, instead of after the 20 s fallback
    SimKeyboardFocus.unfocus(this.guid);

    // Destroy all subscriptions to remove all references to this instance.
    this.subs.forEach((x) => x.destroy());

    if (!this.props.handleFocusBlurExternally) {
      this.textInputRef.getOrDefault()?.removeEventListener('focus', this.onFocusHandler);
      this.textInputRef.getOrDefault()?.removeEventListener('blur', this.onBlurHandler);
      this.spanningDivRef.getOrDefault()?.removeEventListener('click', this.onFocusTextInputHandler);
      this.leadingUnitRef.getOrDefault()?.removeEventListener('click', this.onFocusTextInputHandler);
      this.trailingUnitRef.getOrDefault()?.removeEventListener('click', this.onFocusTextInputHandler);
    }

    this.props.dataEntryFormat?.destroy?.();

    super.destroy();
  }

  render(): VNode {
    return (
      <div ref={this.topRef} class={`mfd-input-field-root ${this.props.class ?? ''}`}>
        <div
          ref={this.containerRef}
          class={{
            'mfd-input-field-container': true,
            'kccu-frame': true,
            inactive: this.inactive,
            disabled: this.disabledWhenActive,
          }}
          style={`${this.props.containerStyle ?? ''}`}
        >
          <span
            ref={this.leadingUnitRef}
            class={`mfd-label-unit ${this.props.bigUnit ? 'bigger' : ''} mfd-unit-leading mfd-input-field-unit`}
            style={{ visibility: this.unitVisibility }}
          >
            {this.leadingUnit}
          </span>
          <div
            ref={this.spanningDivRef}
            class="mfd-input-field-text-input-container"
            style={`justify-content: ${this.alignTextSub.get()};`}
          >
            <span
              ref={this.textInputRef}
              tabIndex={-1}
              class={{
                'mfd-input-field-text-input': true,
                'kccu-target': true,
                'kccu-field': true,
                validating: this.isValidating,
                computedByFms: this.props.enteredByPilot?.map((v) => !v).withLifecycle(this.defaultLifecycle) ?? false,
                valueSelected: this.valueSelected,
                tmpy: this.props.tmpyActive
                  ? MappedSubject.create(
                      ([tmpy, focused]) => {
                        return tmpy && !focused; // Typing is always blue
                      },
                      this.props.tmpyActive,
                      this.isFocused,
                    ).withLifecycle(this.defaultLifecycle)
                  : false,
                editing: this.editing,
                inactive: this.inactive,
                disabled: this.disabledWhenActive,
                white: this.props.whiteInactive ?? false,
              }}
            >
              .
            </span>
            <span ref={this.caretRef} class="mfd-input-field-caret" />
          </div>
          <span
            ref={this.trailingUnitRef}
            class={`mfd-label-unit ${this.props.bigUnit ? 'bigger' : ''} mfd-unit-trailing mfd-input-field-unit`}
            style={{ visibility: this.unitVisibility }}
          >
            {this.trailingUnit}
          </span>
        </div>
      </div>
    );
  }
}
