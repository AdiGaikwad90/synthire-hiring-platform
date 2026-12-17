"use client";
import * as React from "react";

export interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> {
  label?: React.ReactNode;
  error?: string | null;
  hint?: string;
  icon?: React.ReactNode;
  suffix?: React.ReactNode;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, hint, icon, suffix, className = "", ...rest }, ref) => (
    <label className={`tsField ${error ? "tsField-error" : ""} ${className}`}>
      {label && <span className="tsField-label">{label}</span>}
      <span className="tsField-input">
        {icon && <span className="tsField-icon">{icon}</span>}
        <input ref={ref} {...rest} />
        {suffix && <span className="tsField-suffix">{suffix}</span>}
      </span>
      {(error || hint) && (
        <span className={error ? "tsField-errorMsg" : "tsField-hint"}>{error || hint}</span>
      )}
    </label>
  )
);
Input.displayName = "Input";

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: React.ReactNode;
  hint?: string;
  /** Shown in place of the hint, in the error style. */
  error?: string | null;
  /**
   * Shows the count as `maxLength` does, and lets the text go over it: the
   * browser cuts a paste at `maxLength` and says nothing. Say what is wrong in
   * `error`, and keep the form's submit off (SYN-119).
   */
  limit?: number;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ label, hint, error, limit, maxLength, value = "", onChange, className = "", ...rest }, ref) => {
    const v = (value as string) || "";
    const max = maxLength ?? limit;
    return (
      <label className={`tsField ${error ? "tsField-error" : ""} ${className}`}>
        {label && <span className="tsField-label">{label}</span>}
        <textarea ref={ref} value={v} onChange={onChange} maxLength={maxLength} aria-invalid={error ? true : undefined} {...rest} />
        {(error || hint || max) && (
          <span className={error ? "tsField-errorMsg" : "tsField-hint"} style={{ display: "flex", justifyContent: "space-between" }}>
            <span>{error || hint}</span>
            {max && (
              <span>
                {v.length}/{max}
              </span>
            )}
          </span>
        )}
      </label>
    );
  }
);
Textarea.displayName = "Textarea";
