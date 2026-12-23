import type { ReactNode } from 'react';
import { HighlightedText } from './HighlightedText';
import type { Tone } from '../lib/format';

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function ProgressBar({ value, max, label, tone }: { value: number; max: number; label: string; tone?: 'bad' }) {
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <div
      className={`bar${tone ? ` bar-${tone}` : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
    >
      <div className="bar-fill" style={{ width: `${ratio * 100}%` }} />
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span className="spinner-wrap" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function Notice({
  tone = 'info',
  title,
  children,
  action,
}: {
  tone?: 'info' | 'warn' | 'bad' | 'good';
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={`notice notice-${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <div>
        {title && <strong>{title}</strong>}
        {children && <p>{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ScreenHead({ title, lead }: { title: string; lead?: string }) {
  return (
    <header className="screen-head">
      <h2 tabIndex={-1} id="screen-title">
        {title}
      </h2>
      {lead && <p className="lead">{lead}</p>}
    </header>
  );
}

export function Sample({ source, target }: { source: string; target: string }) {
  return (
    <span className="sample">
      <HighlightedText text={source} /> <span aria-hidden="true">→</span> <span className="sr-only">번역:</span>
      <HighlightedText text={target} />
    </span>
  );
}
