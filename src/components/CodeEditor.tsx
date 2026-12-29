import { useMemo, useRef, useState } from 'react';
import type { FileLanguage } from '../types/hosting';
import { tokenizeLine, type TokenType } from '../utils/codeTools';

interface CodeEditorProps {
  value: string;
  language: FileLanguage;
  onChange: (next: string) => void;
  disabled?: boolean;
  onSaveShortcut?: () => void;
}

const TOKEN_CLASSES: Record<TokenType, string> = {
  plain: 'text-slate-200',
  keyword: 'text-[#C792EA]',
  string: 'text-[#98C379]',
  comment: 'text-slate-500 italic',
  number: 'text-[#F78C6C]',
  function: 'text-[#61AFEF]',
  property: 'text-[#E5C07B]',
  punctuation: 'text-slate-400',
};

export function CodeEditor({
  value,
  language,
  onChange,
  disabled = false,
  onSaveShortcut,
}: CodeEditorProps) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);

  const lines = useMemo(() => value.split('\n'), [value]);
  const tokenizedLines = useMemo(
    () => lines.map((line) => tokenizeLine(line, language)),
    [lines, language],
  );

  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    const top = e.currentTarget.scrollTop;
    const left = e.currentTarget.scrollLeft;
    setScrollTop(top);
    if (preRef.current) {
      preRef.current.scrollTop = top;
      preRef.current.scrollLeft = left;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = top;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSaveShortcut?.();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${value.slice(0, start)}  ${value.slice(end)}`;
      onChange(next);
      requestAnimationFrame(() => {
        target.selectionStart = start + 2;
        target.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div
      dir="ltr"
      data-scroll-top={scrollTop}
      className="relative flex flex-1 min-h-[440px] max-h-[620px] bg-[#070A0F] overflow-hidden font-mono text-[13px] leading-[1.65]"
    >
      {/* Line numbers gutter */}
      <div
        ref={gutterRef}
        aria-hidden="true"
        className="w-12 shrink-0 bg-[#0A0E16] border-r border-[#1A2130] py-4 px-2 text-right select-none overflow-hidden text-slate-600 tabular-nums"
      >
        {lines.map((_, idx) => (
          <div key={idx} className="leading-[1.65]">
            {idx + 1}
          </div>
        ))}
      </div>

      {/* Layered syntax highlight + transparent editable textarea */}
      <div className="relative flex-1 min-w-0 overflow-hidden">
        <pre
          ref={preRef}
          aria-hidden="true"
          className="absolute inset-0 m-0 py-4 px-4 overflow-hidden pointer-events-none whitespace-pre font-mono text-[13px] leading-[1.65] text-left"
        >
          {tokenizedLines.map((tokens, lineIdx) => (
            <div key={lineIdx} className="min-h-[1.65em]">
              {tokens.length === 0 ? (
                <span>{' '}</span>
              ) : (
                tokens.map((tok, tIdx) => (
                  <span key={tIdx} className={TOKEN_CLASSES[tok.type]}>
                    {tok.text}
                  </span>
                ))
              )}
            </div>
          ))}
        </pre>

        <textarea
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onScroll={handleScroll}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          aria-label="محرر الكود البرمجي"
          className="absolute inset-0 w-full h-full m-0 py-4 px-4 bg-transparent text-transparent caret-blue-400 resize-none focus:outline-none overflow-auto whitespace-pre font-mono text-[13px] leading-[1.65] text-left selection:bg-blue-600/35 selection:text-transparent disabled:opacity-50"
        />
      </div>
    </div>
  );
}
