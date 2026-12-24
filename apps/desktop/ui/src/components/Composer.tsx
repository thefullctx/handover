import { useLayoutEffect, type RefObject, type TextareaHTMLAttributes } from "react";
import { Icon } from "../Icons";
import { fmtBytes } from "../lib/format";
import type { Draft } from "../lib/types";

interface Props extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value"> {
  draft: Draft;
  onDraft: (d: Draft) => void;
  inputRef: RefObject<HTMLTextAreaElement>;
}

/** A text box that grows with its text, and the files dropped onto it. */
export default function Composer({ draft, onDraft, inputRef, ...rest }: Props) {
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft.text, inputRef]);

  return (
    <div className="composer">
      <textarea
        ref={inputRef}
        rows={1}
        spellCheck={false}
        autoComplete="off"
        value={draft.text}
        onChange={(e) => onDraft({ ...draft, text: e.target.value })}
        {...rest}
      />
      {draft.files.length > 0 && (
        <div className="dropped-files" data-testid="dropped-files">
          {draft.files.map((f) => (
            <span key={f.path} className="file-chip" title={f.path}>
              <span className="file-chip-name">{f.name}</span>
              <span className="file-chip-size">{fmtBytes(f.size)}</span>
              <button
                type="button"
                aria-label={`Remove ${f.name}`}
                onClick={() => {
                  onDraft({ ...draft, files: draft.files.filter((x) => x.path !== f.path) });
                  inputRef.current?.focus();
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
