import { useId, useLayoutEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function Select<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: readonly (T | { value: T; label: string })[];
  onChange: (value: T) => void; disabled?: boolean;
}) {
  return <label className="field">
    <span className="label">{label}</span>
    <select name={label} value={value} disabled={disabled} onChange={event => onChange(event.target.value as T)}>
      {options.map(option => typeof option === 'string'
        ? <option key={option} value={option}>{option}</option>
        : <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>;
}

export function Segments<T extends string>({ label, value, options, onChange, labels }: {
  label: string; value: T; options: readonly T[]; onChange: (value: T) => void;
  labels?: Record<T, string>;
}) {
  const id = useId();
  return <fieldset className="segments">
    <legend className="sr-only">{label}</legend>
    {options.map(option => <label key={option}>
      <input type="radio" name={id} value={option} checked={option === value} onChange={() => onChange(option)} />
      <span>{labels?.[option] ?? option}</span>
    </label>)}
  </fieldset>;
}

export function localizeInvalidField(event: FormEvent) {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
  const validity = field.validity;
  const missing = field.name === 'prompt' ? '请输入正向提示词。' : '请填写此字段。';
  const message = validity.badInput ? '请输入有效数字。'
    : validity.valueMissing ? missing
    : validity.rangeUnderflow && field instanceof HTMLInputElement ? `请输入不小于 ${field.min} 的值。`
    : validity.rangeOverflow && field instanceof HTMLInputElement ? `请输入不大于 ${field.max} 的值。`
    : validity.stepMismatch ? '请输入符合步进要求的数值。' : '请输入有效值。';
  field.setCustomValidity(message);
}

export function clearFieldError(event: FormEvent) {
  const field = event.target;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.setCustomValidity('');
}

export function Modal({ title, onClose, children, className, busy }: {
  title: string; onClose: () => void; children: ReactNode; className?: string; busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className={className} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="panel-head">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="icon-button" aria-label={`关闭${title}`} disabled={busy} onClick={onClose}><X aria-hidden="true" /></button>
    </div>
    {children}
  </dialog>;
}
