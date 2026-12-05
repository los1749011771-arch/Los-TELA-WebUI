import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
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

export function Segments<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly T[]; onChange: (value: T) => void;
}) {
  const id = useId();
  return <fieldset className="segments">
    <legend className="sr-only">{label}</legend>
    {options.map(option => <label key={option}>
      <input type="radio" name={id} value={option} checked={option === value} onChange={() => onChange(option)} />
      <span>{option}</span>
    </label>)}
  </fieldset>;
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className="panel-head">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="icon-button" aria-label={`Close ${title}`} onClick={onClose}><X aria-hidden="true" /></button>
    </div>
    {children}
  </dialog>;
}
