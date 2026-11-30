import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GitFork, X, Plus, RefreshCw, Trash2, Pencil } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import type { GithubPoolSummary } from '../../../src/types/githubPool';
import { useGithubPool } from '../hooks/useGithubPool';
import { apiGet, apiPut, type ApiResponse } from '../utils/fetchInterceptor';
import SecretInput from './SecretInput';

export default function GithubPoolManager({
  catalog,
  onSaved,
  onDirtyChange,
  onStatusChange,
  disabled = false,
}: {
  catalog: string;
  onSaved: () => Promise<unknown>;
  onDirtyChange: (dirty: boolean) => void;
  onStatusChange: (enabled: boolean) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useSearchParams();
  const dialog = useRef<HTMLDivElement>(null);
  const nextTokenId = useRef(0);
  const { pool: initial, error, reload } = useGithubPool(catalog);
  const [pool, setPool] = useState<GithubPoolSummary>();
  const [retained, setRetained] = useState<string[]>([]);
  const [tokens, setTokens] = useState<{ id: number; value: string; note: string }[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [replacements, setReplacements] = useState<Record<string, string>>({});
  const [savedTokens, setSavedTokens] = useState<Record<string, string>>({});
  const [tokenRevision, setTokenRevision] = useState<string>();
  const [tokensReady, setTokensReady] = useState(false);
  const [editingNote, setEditingNote] = useState<string>();
  const [enabled, setEnabled] = useState(false);
  const open = search.get('pool') === 'github';
  const [working, setBusy] = useState(false);
  const busy = working || disabled;
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const apply = (next: GithubPoolSummary) => {
    setPool(next);
    setRetained(next.accounts.map((account) => account.id));
    setEnabled(next.enabled);
    setTokens([]);
    setNotes(Object.fromEntries(next.accounts.map((account) => [account.id, account.note || ''])));
    setReplacements({});
    setDirty(false);
  };
  useEffect(() => {
    if (initial) apply(initial);
  }, [initial]);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    onStatusChange(pool?.enabled === true);
  }, [pool?.enabled, onStatusChange]);
  const close = () => {
    if (working || (dirty && !window.confirm(t('startupAccounts.discard')))) return;
    if (pool) apply(pool);
    setMessage('');
    if (search.get('pool') === 'github') {
      const next = new URLSearchParams(search);
      next.delete('pool');
      setSearch(next, { replace: true });
    }
  };
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(
      () => dialog.current?.querySelector<HTMLButtonElement>('button')?.focus(),
      0,
    );
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [open]);
  useEffect(() => {
    if (!open) {
      setSavedTokens({});
      setTokensReady(false);
      setEditingNote(undefined);
      return;
    }
    let active = true;
    setTokensReady(false);
    void apiGet<ApiResponse<{ revision?: string; tokens: Record<string, string> }>>(
      `/github-pools/${encodeURIComponent(catalog)}/tokens`,
    )
      .then((result) => {
        if (!active) return;
        if (!result.success || !result.data)
          throw new Error(result.error || result.message || t('githubPool.failed'));
        setSavedTokens(result.data.tokens);
        setTokenRevision(result.data.revision);
        setTokensReady(true);
      })
      .catch((reason: unknown) => {
        if (active) {
          setFailed(true);
          setMessage(reason instanceof Error ? reason.message : t('githubPool.failed'));
        }
      });
    return () => {
      active = false;
    };
  }, [catalog, open, pool?.revision, t]);
  const refresh = async () => {
    if (dirty && !window.confirm(t('startupAccounts.discard'))) return;
    setBusy(true);
    setMessage('');
    try {
      const next = await reload();
      if (next) apply(next);
    } catch (reason) {
      setFailed(true);
      setMessage(reason instanceof Error ? reason.message : t('githubPool.failed'));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!pool || !tokensReady || tokenRevision !== pool.revision) return;
    if (enabled !== pool.enabled && !window.confirm(t('githubPool.switchConfirm'))) return;
    setBusy(true);
    setMessage('');
    setFailed(false);
    try {
      const result = await apiPut<ApiResponse<GithubPoolSummary>>(
        `/github-pools/${encodeURIComponent(catalog)}`,
        {
          revision: pool.revision ?? null,
          enabled,
          retainIds: retained,
          tokens: tokens.map((entry) => entry.value.trim()),
          tokenNotes: tokens.map((entry) => entry.note.trim()),
          notes: Object.fromEntries(retained.map((id) => [id, notes[id] || ''])),
          replacements: Object.entries(replacements)
            .filter(([id]) => retained.includes(id))
            .map(([id, token]) => ({ id, token: token.trim() })),
        },
      );
      if (!result.success || !result.data)
        throw new Error(result.error || result.message || t('githubPool.failed'));
      apply(result.data);
      setMessage(t('githubPool.saved'));
      await onSaved();
    } catch (reason) {
      setFailed(true);
      setMessage(reason instanceof Error ? reason.message : t('githubPool.failed'));
    } finally {
      setBusy(false);
    }
  };
  const removedActive =
    pool?.activeAccounts.filter((account) => !retained.includes(account.id)) || [];
  return (
    <>
      <button
        type="button"
        className="hub-btn shrink-0"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          const next = new URLSearchParams(search);
          next.set('pool', 'github');
          setSearch(next, { replace: true });
        }}
      >
        <GitFork size={15} aria-hidden />
        {t('githubPool.entry')}
        {pool && (
          <span className="inline-flex items-center gap-1.5 text-xs text-[var(--hub-ink-3)]">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor: pool.enabled ? 'var(--hub-ok, #10b981)' : 'var(--hub-ink-3)',
              }}
            />
            {t(pool.enabled ? 'githubPool.entryEnabled' : 'githubPool.entryDisabled', {
              count: pool.accounts.length,
            })}
          </span>
        )}
      </button>
      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
            onClick={(event) => {
              if (event.target === event.currentTarget) close();
            }}
          >
            <div
              ref={dialog}
              role="dialog"
              aria-modal="true"
              aria-labelledby="github-pool-title"
              aria-describedby="github-pool-description"
              className="hub-card flex max-h-[90dvh] w-full max-w-2xl flex-col shadow-xl"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
                if (event.key === 'Tab') {
                  const controls = Array.from(
                    dialog.current?.querySelectorAll<HTMLElement>(
                      'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
                    ) || [],
                  );
                  const first = controls[0];
                  const last = controls[controls.length - 1];
                  if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last?.focus();
                  }
                  if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first?.focus();
                  }
                }
              }}
            >
              <div className="flex items-center justify-between gap-4 border-b border-[var(--hub-line)] px-6 py-5">
                <div>
                  <h2 id="github-pool-title" className="hub-editor-heading !mb-1">
                    {t('githubPool.title')}
                  </h2>
                  <p className="hub-config-note">{t('githubPool.scope', { catalog })}</p>
                </div>
                <button
                  type="button"
                  className="hub-icon-btn"
                  disabled={working}
                  aria-label={t('common.close')}
                  onClick={close}
                >
                  <X size={18} />
                </button>
              </div>
              <div id="github-pool" className="space-y-5 overflow-y-auto px-6 py-5">
                <p id="github-pool-description" className="hub-config-note">
                  {t('githubPool.help')}
                </p>
                {pool && (
                  <>
                    <label className="hub-checkbox-label">
                      <input
                        type="checkbox"
                        checked={enabled}
                        disabled={busy}
                        onChange={(event) => {
                          setEnabled(event.target.checked);
                          setDirty(true);
                        }}
                      />
                      {t('githubPool.usePool')}
                    </label>
                    <div className="divide-y divide-[var(--hub-line)]">
                      {pool.accounts
                        .filter((account) => retained.includes(account.id))
                        .map((account) => (
                          <div key={account.id} className="space-y-2.5 py-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="text-sm font-medium break-all">
                                  {account.login}
                                </span>
                                {editingNote === account.id && (
                                  <input
                                    className="hub-input !h-7 !py-1 !text-xs w-44 max-w-full"
                                    aria-label={t('githubPool.note')}
                                    value={notes[account.id] || ''}
                                    maxLength={500}
                                    disabled={busy}
                                    placeholder={t('githubPool.notePlaceholder')}
                                    autoFocus
                                    onChange={(event) => {
                                      setNotes({ ...notes, [account.id]: event.target.value });
                                      setDirty(true);
                                    }}
                                    onKeyDown={(event) => {
                                      if (event.key === 'Enter') {
                                        event.preventDefault();
                                        setEditingNote(undefined);
                                      }
                                    }}
                                  />
                                )}
                                {editingNote !== account.id && notes[account.id] && (
                                  <span className="text-xs text-[var(--hub-ink-3)] break-words">
                                    {notes[account.id]}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  className="hub-icon-btn sm shrink-0"
                                  disabled={busy}
                                  aria-label={t('githubPool.editNote', { name: account.login })}
                                  onClick={() =>
                                    setEditingNote(
                                      editingNote === account.id ? undefined : account.id,
                                    )
                                  }
                                >
                                  <Pencil size={12} />
                                </button>
                              </div>
                              <div className="flex flex-wrap items-center gap-3">
                                <span className="hub-tag">
                                  {t(
                                    account.occupied
                                      ? 'githubPool.occupied'
                                      : account.cooldownUntil > Date.now()
                                        ? 'githubPool.cooling'
                                        : 'githubPool.available',
                                  )}
                                </span>
                                {account.cooldownUntil > Date.now() && (
                                  <span className="hub-config-note">
                                    {new Date(account.cooldownUntil).toLocaleString()}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  className="hub-btn danger"
                                  disabled={busy}
                                  aria-label={t('githubPool.remove', { name: account.login })}
                                  onClick={() => {
                                    setRetained(retained.filter((id) => id !== account.id));
                                    setDirty(true);
                                  }}
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </div>
                            <SecretInput
                              aria-label={t('githubPool.tokenFor', { name: account.login })}
                              secretLabel={t('githubPool.tokenFor', { name: account.login })}
                              className="hub-input"
                              wrapperClassName="min-w-0"
                              value={replacements[account.id] ?? savedTokens[account.id] ?? ''}
                              disabled={busy || !tokensReady || tokenRevision !== pool.revision}
                              placeholder={tokensReady ? '' : t('credentials.loading')}
                              autoComplete="new-password"
                              maxLength={512}
                              onChange={(event) => {
                                const next = { ...replacements };
                                if (event.target.value === savedTokens[account.id])
                                  delete next[account.id];
                                else next[account.id] = event.target.value;
                                setReplacements(next);
                                setDirty(true);
                              }}
                            />
                          </div>
                        ))}
                      {tokens.map((entry, index) => (
                        <div key={entry.id} className="flex flex-wrap items-end gap-3 py-3">
                          <label className="hub-field min-w-0 flex-1">
                            <span className="hub-label">
                              {t('githubPool.newToken', { number: index + 1 })}
                            </span>
                            <SecretInput
                              className="hub-input"
                              value={entry.value}
                              autoComplete="new-password"
                              disabled={busy}
                              maxLength={512}
                              onChange={(event) => {
                                setTokens(
                                  tokens.map((row) =>
                                    row.id === entry.id
                                      ? { ...row, value: event.target.value }
                                      : row,
                                  ),
                                );
                                setDirty(true);
                              }}
                            />
                          </label>
                          <label className="hub-field min-w-0 flex-[0_1_200px]">
                            <span className="hub-label">{t('githubPool.note')}</span>
                            <input
                              className="hub-input"
                              value={entry.note}
                              maxLength={500}
                              disabled={busy}
                              placeholder={t('githubPool.notePlaceholder')}
                              onChange={(event) => {
                                setTokens(
                                  tokens.map((row) =>
                                    row.id === entry.id
                                      ? { ...row, note: event.target.value }
                                      : row,
                                  ),
                                );
                                setDirty(true);
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            className="hub-btn danger"
                            disabled={busy}
                            aria-label={t('githubPool.remove', { name: String(index + 1) })}
                            onClick={() => {
                              setTokens(tokens.filter((row) => row.id !== entry.id));
                              setDirty(true);
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                    {!retained.length && !tokens.length && (
                      <p className="hub-sub">{t('githubPool.empty')}</p>
                    )}
                    {removedActive.length > 0 && (
                      <p className="hub-config-note">
                        {t('githubPool.pinned', {
                          names: removedActive.map((account) => account.login).join(', '),
                        })}
                      </p>
                    )}
                    <p className="hub-config-note">
                      {t(enabled ? 'githubPool.poolBehavior' : 'githubPool.legacyBehavior')}
                    </p>
                    <div className="flex flex-wrap gap-3">
                      <button
                        type="button"
                        className="hub-btn"
                        disabled={busy || retained.length + tokens.length >= 50}
                        onClick={() => {
                          setTokens([
                            ...tokens,
                            { id: ++nextTokenId.current, value: '', note: '' },
                          ]);
                          setDirty(true);
                        }}
                      >
                        <Plus size={15} />
                        {t('githubPool.add')}
                      </button>
                      <button
                        type="button"
                        className="hub-btn primary"
                        disabled={
                          busy ||
                          !dirty ||
                          !tokensReady ||
                          tokenRevision !== pool?.revision ||
                          tokens.some((entry) => !entry.value.trim()) ||
                          Object.entries(replacements).some(
                            ([id, token]) => retained.includes(id) && !token.trim(),
                          ) ||
                          (enabled && !retained.length && !tokens.length)
                        }
                        onClick={() => void save()}
                      >
                        {t('githubPool.save')}
                      </button>
                      <button
                        type="button"
                        className="hub-btn"
                        disabled={busy}
                        onClick={() => void refresh()}
                      >
                        <RefreshCw size={14} />
                        {t('githubPool.refresh')}
                      </button>
                    </div>
                  </>
                )}
                {((error && !pool) || message) && (
                  <p
                    role={(error && !pool) || failed ? 'alert' : 'status'}
                    className="text-sm text-[var(--hub-ink-2)]"
                  >
                    {(!pool && error) || message}
                  </p>
                )}
                {!pool && error && (
                  <button
                    type="button"
                    className="hub-btn"
                    disabled={busy}
                    onClick={() => void refresh()}
                  >
                    <RefreshCw size={14} />
                    {t('githubPool.refresh')}
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
