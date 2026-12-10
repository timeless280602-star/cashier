'use client';
import { useQuery } from '@tanstack/react-query';
import { normalizePhone, pointsEarned } from '@tenant-os/domain';
import { AlertTriangle, Cake, Check, Gift, Search, Ticket, UserPlus, UserRound, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, qs } from '@/lib/api';
import type { MemberHit, PosMember, VoucherCheck } from '@/lib/customers';
import { rp } from '@/lib/sales';
import { usePos } from './context';
import { Modal } from './dialogs';

const IC = { strokeWidth: 1.75, 'aria-hidden': true } as const;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Terjadi kesalahan');
const initials = (n: string) =>
  n
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');

/**
 * Member, points reward and voucher on the order being rung up. The till sees a masked number only; the
 * server checks the voucher and the reward again when the order is placed.
 */
export function MemberBar() {
  const x = usePos();
  const c = x.cart;
  const m = c.member;
  const [rewards, setRewards] = useState(false);
  const [voucher, setVoucher] = useState(false);
  const reward = m && c.rewardId ? m.rewards.find((r) => r.id === c.rewardId) : null;
  return (
    <div className="mbr">
      {m ? (
        <div className="mbr-card" aria-label={`Member ${m.name}`}>
          <span className="mbr-av" style={m.tier?.color ? { background: m.tier.color } : undefined} aria-hidden>
            {initials(m.name)}
          </span>
          <span className="mbr-who">
            <b>{m.name}</b>
            <small>
              {m.phone}
              {m.tier ? ` · ${m.tier.name}` : ''}
              {m.visits ? ` · ${m.visits}× datang` : ' · kunjungan pertama'}
            </small>
          </span>
          {m.birthdayToday && (
            <span className="badge b-info" title="Hari ini ulang tahun">
              <Cake size={13} {...IC} />
              Ultah
            </span>
          )}
          {m.loyaltyEnabled && (
            <span className="mbr-pts">
              <b className="num">{m.points.toLocaleString('id-ID')}</b>
              <small>poin</small>
            </span>
          )}
          <button className="mbr-x" aria-label="Lepas member dari pesanan" onClick={() => x.setCart({ member: null, rewardId: null })}>
            <X size={16} {...IC} />
          </button>
        </div>
      ) : null}
      <div className="mbr-acts">
        {!m && (
          <button className="btn sm" onClick={() => x.setModal({ k: 'member' })} disabled={!x.online} title={x.online ? undefined : 'Member butuh koneksi'}>
            <UserRound size={16} {...IC} />
            Member
          </button>
        )}
        {m && m.loyaltyEnabled && m.rewards.length > 0 && !reward && (
          <button className="btn sm" aria-expanded={rewards} onClick={() => setRewards(!rewards)} disabled={!c.lines.length}>
            <Gift size={16} {...IC} />
            Tukar poin
          </button>
        )}
        {reward && (
          <span className="mbr-chip ok">
            <Gift size={14} {...IC} />
            {reward.name} · −{reward.pointsCost} poin
            <button aria-label="Batalkan tukar poin" onClick={() => x.setCart({ rewardId: null })}>
              <X size={14} {...IC} />
            </button>
          </span>
        )}
        {c.voucher ? (
          <span className="mbr-chip">
            <Ticket size={14} {...IC} />
            <b>{c.voucher.code}</b> · {c.voucher.rule.name}
            <button aria-label="Hapus voucher" onClick={() => x.setCart({ voucher: null })}>
              <X size={14} {...IC} />
            </button>
          </span>
        ) : (
          !voucher && (
            <button className="btn sm" onClick={() => setVoucher(true)} disabled={!c.lines.length || !x.online} title={x.online ? undefined : 'Voucher butuh koneksi'}>
              <Ticket size={16} {...IC} />
              Voucher
            </button>
          )
        )}
      </div>
      {voucher && !c.voucher && <VoucherEntry onDone={() => setVoucher(false)} />}
      {rewards && m && !reward && (
        <ul className="mbr-rw" aria-label="Hadiah poin">
          {m.rewards.map((r) => (
            <li key={r.id}>
              <button
                disabled={!r.affordable}
                onClick={() => {
                  x.setCart({ rewardId: r.id });
                  setRewards(false);
                }}
              >
                <span>
                  <b>{r.name}</b>
                  <small>{r.kind === 'amount' ? `Potongan ${rp(r.value)}` : 'Menu gratis (harus ada di pesanan)'}</small>
                </span>
                <span className="num">{r.pointsCost} poin</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function VoucherEntry({ onDone }: { onDone: () => void }) {
  const x = usePos();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const check = async () => {
    const v = code.trim().toUpperCase();
    if (v.length < 3) return setErr('Kode voucher minimal 3 karakter');
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<VoucherCheck>('/pos/vouchers/check', { code: v, customerId: x.cart.member?.id ?? null });
      x.setCart({ voucher: { code: r.code, rule: r.rule } });
      toast.success(`Voucher ${r.code} dipakai · ${r.rule.name}`);
      onDone();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mbr-v"
      onSubmit={(e) => {
        e.preventDefault();
        check();
      }}
    >
      <input
        className="field"
        aria-label="Kode voucher"
        placeholder="Kode voucher"
        autoFocus
        autoCapitalize="characters"
        maxLength={24}
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
      />
      <button className="btn sm pri" disabled={busy || !code}>
        {busy ? 'Memeriksa…' : 'Pakai'}
      </button>
      <button type="button" className="btn sm" onClick={onDone}>
        Batal
      </button>
      {err && (
        <p className="err" role="alert" style={{ gridColumn: '1/-1', margin: 0 }}>
          <AlertTriangle size={14} {...IC} />
          {err}
        </p>
      )}
    </form>
  );
}

/** Promotion, reward and points lines for the cart ledger. */
export function PromoLedger() {
  const x = usePos();
  if (!x.priced.ok) return null;
  const r = x.priced.r;
  const m = x.cart.member;
  const earn = m && x.menu.loyalty?.enabled ? pointsEarned(r.net, x.menu.loyalty, m.tier?.multiplierBp ?? 10_000) : 0;
  return (
    <>
      {r.promotions.map((p) => (
        <div key={p.promotionId} className="neg">
          <span>
            {p.voucher ? 'Voucher · ' : 'Promo · '}
            {p.name}
          </span>
          <span className="num">−{rp(p.amount)}</span>
        </div>
      ))}
      {r.reward ? (
        <div className="neg">
          <span>Tukar poin · {r.reward.name}</span>
          <span className="num">−{rp(r.reward.amount)}</span>
        </div>
      ) : null}
      {earn > 0 ? (
        <div className="mbr-earn">
          <span>{m!.name.split(' ')[0]} dapat poin setelah lunas</span>
          <span className="num">+{earn}</span>
        </div>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------ find or register a member

export function MemberModal() {
  const x = usePos();
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [mode, setMode] = useState<'find' | 'new'>('find');
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const hits = useQuery({
    queryKey: ['pos-members', term],
    queryFn: () => api.get<MemberHit[]>(`/pos/customers${qs({ q: term })}`),
    enabled: term.length >= 2,
  });
  const attach = (m: PosMember) => {
    x.setCart({ member: m, rewardId: null, customerName: x.cart.customerName || m.name });
    x.setModal(null);
    toast.success(`${m.name} terpasang ke pesanan`);
  };
  const pick = async (id: string) => {
    setBusy(id);
    try {
      attach(await api.get<PosMember>(`/pos/customers/${id}`));
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(null);
    }
  };
  const phone = normalizePhone(q);
  return (
    <Modal title={mode === 'find' ? 'Pilih member' : 'Daftar member baru'} onClose={() => x.setModal(null)}>
      {mode === 'find' ? (
        <div className="mbm">
          <div className="search" style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <Search className="ic" size={18} {...IC} />
            <input
              className="field"
              data-af
              style={{ paddingLeft: 38 }}
              aria-label="Nomor HP atau nama member"
              placeholder="Nomor HP atau nama"
              inputMode="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          {term.length < 2 ? (
            <p className="muted mbm-hint">Ketik nomor HP pelanggan (0812…, +62…, atau 62…) atau sebagian namanya.</p>
          ) : hits.isLoading ? (
            <p className="muted mbm-hint">Mencari…</p>
          ) : hits.error ? (
            <p className="err mbm-hint">
              <AlertTriangle size={14} {...IC} />
              {errMsg(hits.error)}
            </p>
          ) : hits.data?.length ? (
            <ul className="mbm-list">
              {hits.data.map((h) => (
                <li key={h.id}>
                  <button onClick={() => pick(h.id)} disabled={!!busy}>
                    <span className="mbr-av" style={h.tier?.color ? { background: h.tier.color } : undefined} aria-hidden>
                      {initials(h.name)}
                    </span>
                    <span className="mbr-who">
                      <b>{h.name}</b>
                      <small>
                        {h.phone}
                        {h.tier ? ` · ${h.tier.name}` : ''} · {h.visits}× datang
                      </small>
                    </span>
                    <span className="mbr-pts">
                      <b className="num">{h.points}</b>
                      <small>poin</small>
                    </span>
                    {busy === h.id ? <span className="muted">…</span> : <Check size={18} {...IC} style={{ opacity: 0.35 }} />}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty" style={{ padding: '20px 16px' }}>
              <b>Belum terdaftar</b>
              <span>{phone ? 'Nomor ini belum menjadi member.' : 'Tidak ada member dengan nama itu.'}</span>
              <button className="btn dark" onClick={() => setMode('new')}>
                <UserPlus size={16} {...IC} />
                Daftarkan {phone ? 'nomor ini' : 'member baru'}
              </button>
            </div>
          )}
          {term.length >= 2 && !!hits.data?.length && (
            <button className="linkbtn" style={{ padding: '4px 16px 12px' }} onClick={() => setMode('new')}>
              <UserPlus size={16} {...IC} />
              Daftar member baru
            </button>
          )}
        </div>
      ) : (
        <RegisterForm initial={q} onBack={() => setMode('find')} onDone={attach} />
      )}
    </Modal>
  );
}

function RegisterForm({ initial, onBack, onDone }: { initial: string; onBack: () => void; onDone: (m: PosMember) => void }) {
  const looksPhone = !!normalizePhone(initial);
  const [name, setName] = useState(looksPhone ? '' : initial);
  const [phone, setPhone] = useState(looksPhone ? initial : '');
  const [consent, setConsent] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const submit = async () => {
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = 'Isi nama';
    if (!normalizePhone(phone)) e.phone = 'Nomor HP Indonesia tidak valid';
    if (!consent) e.consent = 'Tanyakan dulu: pelanggan harus setuju datanya disimpan';
    setErrs(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      const m = await api.post<PosMember>('/pos/customers', {
        name: name.trim(),
        phone,
        consentMembership: true,
        marketingOptIn: marketing,
        referralCode: ref.trim() ? ref.trim().toUpperCase() : null,
      });
      onDone(m);
    } catch (er) {
      if (er instanceof ApiError && er.details?.fields) setErrs(er.details.fields as Record<string, string>);
      else toast.error(errMsg(er));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mbm-form"
      onSubmit={(ev) => {
        ev.preventDefault();
        submit();
      }}
    >
      <label>
        <span>Nama</span>
        <input className="field" autoFocus={looksPhone || !initial} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        {errs.name && <small className="err">{errs.name}</small>}
      </label>
      <label>
        <span>Nomor HP</span>
        <input className="field" autoFocus={!looksPhone && !!initial} inputMode="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} placeholder="0812-3456-7890" autoComplete="off" />
        {errs.phone && <small className="err">{errs.phone}</small>}
      </label>
      <label>
        <span>Kode referral teman (opsional)</span>
        <input className="field" value={ref} maxLength={6} onChange={(e) => setRef(e.target.value.toUpperCase())} placeholder="6 huruf" autoComplete="off" />
        {errs.referralCode && <small className="err">{errs.referralCode}</small>}
      </label>
      <label className="mbm-check">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>
          <b>Pelanggan setuju</b> nama dan nomor HP-nya disimpan untuk program member dan poin. <small className="muted">Wajib, sesuai UU PDP.</small>
        </span>
      </label>
      {errs.consent && <small className="err">{errs.consent}</small>}
      <label className="mbm-check">
        <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
        <span>Boleh dikirimi info promo (opsional; bisa dicabut kapan saja).</span>
      </label>
      <div className="mbm-foot">
        <button type="button" className="btn" onClick={onBack}>
          Kembali
        </button>
        <button className="btn pri" disabled={busy}>
          <UserPlus size={16} {...IC} />
          {busy ? 'Menyimpan…' : 'Daftarkan & pasang'}
        </button>
      </div>
    </form>
  );
}
