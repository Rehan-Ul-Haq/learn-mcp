import { type ReactNode, useId } from "react";
import { ErrorBox } from "../shared/StateViews";
import { Panel, type WidgetProps } from "./Panel";

export interface FormProps extends WidgetProps {
  // The fields: <FieldGroup>s holding <SelectField>, <NumberField>, <TextField>, <DateField>.
  // Leave them out when there is nothing to fill in, and `empty` says why.
  children?: ReactNode;
  // Beside the Save button, such as an estimated total.
  summary?: ReactNode;
  // What still stops it from being saved, in words. Save is off until it is empty.
  problems: string[];
  // Why the last save failed, in the server's own words.
  error?: { title: string; message: string } | null;
  save: { label: string; busyLabel: string; onSave: () => void };
}

// Fields the user fills in and saves. `busy` means it is being saved: every
// field and button is off, so it can't be sent twice. Its checks are for the
// user's convenience, never for security: the tool behind Save checks
// everything again. When to use it: src/widgets/catalog.ts.
export function Form({ children, summary, problems, error, save, ...panel }: FormProps) {
  const id = useId();
  const { busy = false } = panel;
  return (
    <Panel {...panel} id={id} isEmpty={!children}>
      {/* A <form> for its grouping and labels only. Save is a plain button, not a
          submit: a host's sandbox may leave out "allow-forms", and then the browser
          drops a form submission without a sound (the preview host caught this). */}
      <form onSubmit={(event) => event.preventDefault()} aria-labelledby={id} noValidate>
        <fieldset className="plain" disabled={busy}>
          {children}
          <div className="row spread">
            <span>{summary}</span>
            <button type="button" className="primary" disabled={problems.length > 0} onClick={save.onSave}>
              {busy ? save.busyLabel : save.label}
            </button>
          </div>
        </fieldset>
        {problems.length > 0 && <p className="state">To save: {problems.join("; ")}.</p>}
        {error && <ErrorBox title={error.title}>{error.message}</ErrorBox>}
      </form>
    </Panel>
  );
}

export function FieldGroup({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend>{title}</legend>
      {children}
      {note && <p className="state">{note}</p>}
    </fieldset>
  );
}

interface FieldProps {
  label: string;
  value: string; // as typed or chosen; "" for nothing yet
  onChange: (value: string) => void;
}

export function SelectField({ label, value, onChange, placeholder, options }: FieldProps & { placeholder: string; options: { value: string; label: string }[] }) {
  return (
    <label className="field grow">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{placeholder}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TextField({ label, value, onChange, maxLength, onEnter }: FieldProps & { maxLength: number; onEnter?: () => void }) {
  return (
    <label className="field grow">
      {label}
      <input
        type="text"
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && onEnter?.()}
      />
    </label>
  );
}

export function NumberField({ label, value, onChange, min, max }: FieldProps & { min: number; max: number }) {
  return (
    <label className="field">
      {label}
      <input type="number" inputMode="numeric" min={min} max={max} step={1} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export function DateField({ label, value, onChange, min, max }: FieldProps & { min: string; max: string }) {
  return (
    <label className="field">
      {label}
      <input type="date" min={min} max={max} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}
