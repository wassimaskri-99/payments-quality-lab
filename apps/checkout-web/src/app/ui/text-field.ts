import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { type FormControl, ReactiveFormsModule } from '@angular/forms';

/** A label, its field and what is wrong with it. A password can be shown: nobody can recover one that was mistyped. */
@Component({
  selector: 'app-text-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule],
  template: `
    <label [for]="name()">{{ label() }}</label>
    <div class="control">
      <input
        #field
        [id]="name()"
        [type]="shownType()"
        [autocomplete]="autocomplete()"
        [attr.inputmode]="inputmode() ?? null"
        [formControl]="control()"
        [readonly]="readonly()"
        [attr.aria-required]="required() ? true : null"
        [attr.aria-invalid]="problem() ? true : null"
        [attr.aria-describedby]="problem() ? name() + '-problem' : hint() ? name() + '-hint' : null"
      />
      @if (type() === 'password') {
        <button
          type="button"
          class="secondary"
          [attr.aria-label]="(revealed() ? 'Masquer' : 'Afficher') + ' le ' + label().toLowerCase()"
          (click)="revealed.set(!revealed())"
        >
          {{ revealed() ? 'Masquer' : 'Afficher' }}
        </button>
      }
    </div>
    @if (problem(); as told) {
      <p class="problem" [id]="name() + '-problem'">{{ told }}</p>
    } @else if (hint()) {
      <p class="hint" [id]="name() + '-hint'">{{ hint() }}</p>
    }
  `,
})
export class TextField {
  readonly name = input.required<string>();
  readonly label = input.required<string>();
  readonly control = input.required<FormControl<string>>();
  readonly type = input<'text' | 'email' | 'password' | 'date'>('text');
  readonly autocomplete = input<AutoFill>('off');
  readonly inputmode = input<'decimal' | undefined>();
  readonly readonly = input(false);
  readonly required = input(false, { transform: booleanAttribute });
  readonly problem = input<string | undefined>();
  readonly hint = input<string | undefined>();
  protected readonly revealed = signal(false);
  protected readonly shownType = computed(() => (this.revealed() ? 'text' : this.type()));
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  focus(): void {
    this.field().nativeElement.focus();
  }
}
