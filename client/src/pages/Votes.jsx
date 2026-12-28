import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { format, formatDistanceToNow, isPast } from 'date-fns';
import {
  Plus,
  TrendingUp,
  Minus,
  TrendingDown,
  Clock,
  CheckCircle2,
  ArrowLeft,
  Link2,
  Trash2,
} from 'lucide-react';
import api from '../api/client.js';
import { etInputValueToUtcIso } from '../utils/etDateTime.js';
import PDFModal from '../components/PDFModal.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import PageHeader from '../components/PageHeader.jsx';
import EditorialMasthead from '../components/EditorialMasthead.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Modal from '../components/Modal.jsx';
import AdminOnly from '../components/AdminOnly.jsx';
import RoleBadge from '../components/RoleBadge.jsx';

const ACTION_META = {
  Buy: { icon: TrendingUp, badge: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  Hold: { icon: Minus, badge: 'bg-gold-100 text-gold-800 border-gold-300' },
  Sell: { icon: TrendingDown, badge: 'bg-red-100 text-red-800 border-red-200' },
};

// Analyst-desk descriptors for the two sell-vote choices.
const SELL_ACTION_DESC = {
  Sell: 'Exit the position',
  Hold: 'Maintain',
};
const SELL_ACTIONS = ['Sell', 'Hold'];

// Fixed-amount buy votes are a yes/no ratification of the pinned dollar
// figure. "No" is persisted as Hold so the shared tally machinery — and
// the Buy/Hold/Sell badges — keep working untouched.
const FIXED_ACTIONS = ['Buy', 'Hold'];
const FIXED_ACTION_LABEL = { Buy: 'Buy', Hold: 'No' };
const FIXED_ACTION_DESC = {
  Buy: 'Support the amount',
  Hold: "Don't buy",
};

function ActionBadge({ action, large }) {
  const meta = ACTION_META[action] || ACTION_META.Hold;
  const Icon = meta.icon;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border font-bold uppercase ${meta.badge} ${
        large ? 'px-4 py-1.5 text-base' : 'px-2.5 py-0.5 text-xs'
      }`}
    >
      <Icon className={large ? 'h-5 w-5' : 'h-3.5 w-3.5'} />
      {action}
    </span>
  );
}

// The vote form's attach list is every pitch the club has ever
// scheduled. An approval from this week has to sit above a pitch from
// last spring, or it reads as missing when someone opens Start Vote
// looking for the meeting they just approved.
function pitchTime(p) {
  const t = new Date(p.date).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function splitPitchesForVote(pitches, now = Date.now()) {
  const upcoming = [];
  const earlier = [];
  for (const p of pitches || []) {
    (pitchTime(p) >= now ? upcoming : earlier).push(p);
  }
  upcoming.sort((a, b) => pitchTime(a) - pitchTime(b));
  earlier.sort((a, b) => pitchTime(b) - pitchTime(a));
  return { upcoming, earlier };
}

function pitchOptionLabel(p) {
  const who = p.pitcherName || 'TBD';
  const when = format(new Date(p.date), 'MMM d, yyyy');
  return `${p.ticker} — ${who} (${when})`;
}

function emptyForm() {
  return {
    kind: 'buy',
    ticker: '',
    title: '',
    pitchId: '',
    deadline: '',
    // Buy sessions only. "average" = each Buy voter proposes a figure and
    // we trade the mean; "fixed" = the creator pins fixedAmount and members
    // ratify it.
    amountMode: 'average',
    fixedAmount: '',
    // Sell sessions only. "all" = exit the whole position; "part" = sell
    // sellShares of it; "vote" = each Sell voter names a share count.
    sellMode: 'all',
    sellShares: '',
  };
}

// A vote link is /votes/<session id> or /votes/<ticker>. A ticker can have
// been voted on more than once, so it means the live vote, or the newest
// one when none is live. The API lists sessions newest first.
async function resolveVoteId(ref) {
  if (/^\d+$/.test(ref)) return Number(ref);
  const { data } = await api.get('/votes');
  const matches = data.filter(
    (s) => s.ticker.toUpperCase() === ref.trim().toUpperCase()
  );
  return (matches.find((s) => s.status === 'open') || matches[0])?.id ?? null;
}

export default function Votes() {
  const { ref } = useParams();
  const navigate = useNavigate();
  const { isAdmin } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [pitches, setPitches] = useState([]);
  const [holdings, setHoldings] = useState([]);
  const [detail, setDetail] = useState(null); // full session detail
  const [linkError, setLinkError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState(emptyForm());
  const [submitting, setSubmitting] = useState(false);

  async function loadSessions() {
    const { data } = await api.get('/votes');
    setSessions(data);
  }

  async function loadPitches() {
    const { data } = await api.get('/pitches');
    setPitches(data);
  }

  async function loadHoldings() {
    try {
      const { data } = await api.get('/holdings/quotes');
      setHoldings((data?.holdings || []).filter((h) => !h.isCash));
    } catch {
      setHoldings([]);
    }
  }

  useEffect(() => {
    loadSessions();
    loadPitches();
  }, []);

  // Holdings feed the Sell-vote position picker, which only execs ever see.
  // Gating on isAdmin also keeps /holdings/quotes from firing for general
  // members who open the Votes page.
  useEffect(() => {
    if (isAdmin) loadHoldings();
  }, [isAdmin]);

  async function refreshDetail(id) {
    const { data } = await api.get(`/votes/${id}`);
    setDetail(data);
  }

  // The URL decides which vote is open, so every vote has a link and the
  // browser's back button returns to the list.
  useEffect(() => {
    setDetail(null);
    setLinkError('');
    if (!ref) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const id = await resolveVoteId(ref);
        if (id == null) {
          if (!cancelled) setLinkError(`There is no vote on ${ref.toUpperCase()}.`);
          return;
        }
        const { data } = await api.get(`/votes/${id}`);
        if (!cancelled) setDetail(data);
      } catch (err) {
        if (cancelled) return;
        setLinkError(
          err.response?.status === 404
            ? 'This vote no longer exists.'
            : 'Could not load this vote. Refresh to try again.'
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ref]);

  async function handleCreateSession(e) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const fixed = form.kind === 'buy' && form.amountMode === 'fixed';
      await api.post('/votes', {
        kind: form.kind,
        ticker: form.ticker,
        title: form.title || null,
        pitchId: form.kind === 'buy' && form.pitchId ? Number(form.pitchId) : null,
        deadline: etInputValueToUtcIso(form.deadline),
        amountMode: fixed ? 'fixed' : 'average',
        fixedAmount: fixed ? Number(form.fixedAmount) : null,
        sellMode: form.kind === 'sell' ? form.sellMode : undefined,
        sellShares:
          form.kind === 'sell' && form.sellMode === 'part'
            ? Number(form.sellShares)
            : null,
      });
      setModalOpen(false);
      setForm(emptyForm());
      loadSessions();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCloseSession(id) {
    if (!confirm('Close voting early?')) return;
    await api.post(`/votes/${id}/close`);
    loadSessions();
    if (detail?.id === id) refreshDetail(id);
  }

  async function handleDeleteSession(id) {
    if (!confirm('Delete this voting session and all ballots?')) return;
    await api.delete(`/votes/${id}`);
    setSessions((s) => s.filter((x) => x.id !== id));
    if (detail?.id === id) setDetail(null);
  }

  // Detail view
  if (detail) {
    return (
      <SessionDetail
        session={detail}
        onBack={() => {
          navigate('/votes');
          loadSessions();
        }}
        onRefresh={() => refreshDetail(detail.id)}
        onClose={handleCloseSession}
        onDelete={handleDeleteSession}
      />
    );
  }

  // Following a link: show the vote or say why not, never a flash of the list.
  if (ref) {
    return (
      <>
        <PageHeader kicker="Decisions" title="Voting" />
        <Card>
          <div className="py-8 text-center text-navy-400">
            {linkError || 'Loading vote…'}
            {linkError && (
              <div className="mt-4">
                <Button variant="outline" onClick={() => navigate('/votes')}>
                  See all votes
                </Button>
              </div>
            )}
          </div>
        </Card>
      </>
    );
  }

  const openSessions = sessions.filter((s) => s.status === 'open');
  const closedSessions = sessions.filter((s) => s.status !== 'open');
  const { upcoming: upcomingPitches, earlier: earlierPitches } =
    splitPitchesForVote(pitches);

  return (
    <>
      <PageHeader
        kicker="Decisions"
        title="Voting"
        subtitle="Vote on pitches — general body (3 votes) + leadership (Presidents & CIO, 1 each)."
        actions={
          <AdminOnly>
            <Button onClick={() => setModalOpen(true)} variant="gold">
              <Plus className="h-4 w-4" />
              Start Vote
            </Button>
          </AdminOnly>
        }
      />

      {/* Editorial masthead: session counts + next deadline */}
      <VotesMasthead
        openSessions={openSessions}
        closedSessions={closedSessions}
      />

      {openSessions.length > 0 && (
        <div className="mt-6 mb-8">
          <SectionKicker
            label="Live Now"
            count={openSessions.length}
            accent="emerald"
          />
          <div className="mt-2">
            {openSessions.map((s) => (
              <SessionCard
                key={s.id}
                session={s}
                onClick={() => navigate(`/votes/${s.id}`)}
              />
            ))}
          </div>
        </div>
      )}

      <div>
        <SectionKicker label="Past Sessions" count={closedSessions.length} />
        {closedSessions.length === 0 ? (
          <Card>
            <div className="py-8 text-center text-navy-400">
              No past voting sessions.
            </div>
          </Card>
        ) : (
          <div className="mt-2">
            {closedSessions.map((s) => (
              <SessionCard
                key={s.id}
                session={s}
                onClick={() => navigate(`/votes/${s.id}`)}
              />
            ))}
          </div>
        )}
      </div>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={form.kind === 'sell' ? 'Start Sell Vote' : 'Start Voting Session'} size="md">
        <form onSubmit={handleCreateSession} className="space-y-4">
          {/* What kind of vote: rate a new idea, or decide whether to exit a
              holding we already own. */}
          <div className="grid grid-cols-2 gap-2">
            {[
              { k: 'buy', label: 'Buy pitch', hint: 'Rate a new idea' },
              { k: 'sell', label: 'Sell position', hint: 'Exit a holding' },
            ].map((opt) => (
              <button
                key={opt.k}
                type="button"
                onClick={() => setForm({ ...emptyForm(), kind: opt.k })}
                className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                  form.kind === opt.k
                    ? 'border-gold bg-gold-100/40 ring-1 ring-gold'
                    : 'border-navy-100 bg-white hover:bg-navy-50'
                }`}
              >
                <div className="font-semibold text-navy">{opt.label}</div>
                <div className="text-xs text-navy-400">{opt.hint}</div>
              </button>
            ))}
          </div>
          <div>
            <label className="block text-sm font-medium text-navy">
              {form.kind === 'sell' ? 'Position to sell' : 'Ticker'}
            </label>
            {form.kind === 'sell' ? (
              <select
                required
                value={form.ticker}
                onChange={(e) => setForm({ ...form, ticker: e.target.value.toUpperCase() })}
                className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
              >
                <option value="">Select a holding…</option>
                {holdings.map((h) => (
                  <option key={h.ticker} value={String(h.ticker).toUpperCase()}>
                    {String(h.ticker).toUpperCase()}
                    {h.shares != null ? ` — ${h.shares} sh` : ''}
                    {h.marketValue != null ? ` ($${Math.round(h.marketValue).toLocaleString()})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input
                required
                value={form.ticker}
                onChange={(e) => setForm({ ...form, ticker: e.target.value.toUpperCase() })}
                placeholder="AAPL"
                className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
              />
            )}
          </div>
          {form.kind === 'sell' && (
            <SellSizePicker form={form} setForm={setForm} holdings={holdings} />
          )}
          <div>
            <label className="block text-sm font-medium text-navy">Title / Question (optional)</label>
            <input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder={form.kind === 'sell' ? 'Time to exit AAPL?' : 'Q2 decision on AAPL'}
              className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
            />
          </div>
          {form.kind === 'buy' && (
            <div>
              <label className="block text-sm font-medium text-navy">Attach Pitch (optional)</label>
              <select
                value={form.pitchId}
                onChange={(e) => {
                  const pitchId = e.target.value;
                  const picked = pitches.find((p) => String(p.id) === pitchId);
                  setForm((f) => ({
                    ...f,
                    pitchId,
                    // The ticker is a separate required field. Leaving it
                    // blank after the pitch was chosen is how a vote got
                    // started on the wrong name, or not started at all.
                    ticker: picked ? picked.ticker : f.ticker,
                  }));
                }}
                className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm"
              >
                <option value="">None</option>
                {upcomingPitches.length > 0 && (
                  <optgroup label="Upcoming">
                    {upcomingPitches.map((p) => (
                      <option key={p.id} value={p.id}>
                        {pitchOptionLabel(p)}
                      </option>
                    ))}
                  </optgroup>
                )}
                {earlierPitches.length > 0 && (
                  <optgroup label="Earlier">
                    {earlierPitches.map((p) => (
                      <option key={p.id} value={p.id}>
                        {pitchOptionLabel(p)}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
          )}
          {/* Allocation sizing (buy only). Average lets each Buy voter name
              a figure; Fixed pins one number that members simply ratify. */}
          {form.kind === 'buy' && (
            <div>
              <label className="block text-sm font-medium text-navy">Allocation</label>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {[
                  { m: 'average', label: 'Average of votes', hint: 'Each voter proposes an amount' },
                  { m: 'fixed', label: 'Fixed amount', hint: 'You set it, members approve' },
                ].map((opt) => (
                  <button
                    key={opt.m}
                    type="button"
                    onClick={() => setForm({ ...form, amountMode: opt.m })}
                    className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
                      form.amountMode === opt.m
                        ? 'border-gold bg-gold-100/40 ring-1 ring-gold'
                        : 'border-navy-100 bg-white hover:bg-navy-50'
                    }`}
                  >
                    <div className="font-semibold text-navy">{opt.label}</div>
                    <div className="text-xs text-navy-400">{opt.hint}</div>
                  </button>
                ))}
              </div>
              {form.amountMode === 'fixed' && (
                <div className="mt-2">
                  <label className="block text-sm font-medium text-navy">
                    Fixed amount <span className="text-red-600">*</span>
                  </label>
                  <div className="mt-1 flex items-center">
                    <span className="rounded-l-lg border border-r-0 border-navy-100 bg-navy-50 px-3 py-2 text-sm font-semibold text-navy-400">
                      $
                    </span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={BUY_MIN}
                      max={BUY_MAX}
                      step={100}
                      required
                      value={form.fixedAmount}
                      onChange={(e) => setForm({ ...form, fixedAmount: e.target.value })}
                      placeholder={`${BUY_MIN.toLocaleString()} – ${BUY_MAX.toLocaleString()}`}
                      className="w-full rounded-r-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
                    />
                  </div>
                  <p className="mt-1 text-xs text-navy-400">
                    Members vote Buy to approve this amount, or No. Whole
                    dollars, ${BUY_MIN.toLocaleString()}–${BUY_MAX.toLocaleString()}.
                  </p>
                </div>
              )}
            </div>
          )}
          <div>
            <label className="block text-sm font-medium text-navy">Voting Deadline</label>
            <input
              type="datetime-local"
              required
              value={form.deadline}
              onChange={(e) => setForm({ ...form, deadline: e.target.value })}
              className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Creating…' : 'Start Vote'}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  );
}

// ── Session card (used in the list) ──────────────────────────────────

const usd = (n) => `$${Math.round(n).toLocaleString()}`;

// "≈ $3,840 · 25% of the position" for a share count, given the held
// position ({ shares, price }). Empty when we can't price it.
function sellValueText(shares, position) {
  const n = Number(shares);
  if (!position || !(n > 0)) return '';
  const parts = [];
  if (position.price) parts.push(`≈ ${usd(n * position.price)}`);
  if (position.shares) parts.push(`${Math.round((n / position.shares) * 100)}% of the position`);
  return parts.join(' · ');
}

// "121 shares, $15,486 (11.8% of the fund)"
function positionText(position) {
  if (!position) return '';
  let t = `${position.shares.toLocaleString()} shares`;
  if (position.marketValue != null) t += `, ${usd(position.marketValue)}`;
  if (position.portfolioPct != null) t += ` (${position.portfolioPct.toFixed(1)}% of the fund)`;
  return t;
}

// What a sell vote proposes: the whole position or a set number of shares.
function sellLabel(session) {
  if (session?.amountMode === 'vote') return 'Voters decide how many shares';
  const n = session?.sellShares;
  return n ? `Sell ${n.toLocaleString()} share${n === 1 ? '' : 's'}` : 'Exit the whole position';
}

// Sell-vote sizing: exit the whole holding, or sell part of it.
function SellSizePicker({ form, setForm, holdings }) {
  const held = holdings.find((h) => String(h.ticker).toUpperCase() === form.ticker);
  const heldShares = held?.shares != null ? Math.floor(Number(held.shares)) : null;
  const n = Number(form.sellShares);
  const price =
    held?.shares && held?.marketValue != null ? held.marketValue / held.shares : null;
  return (
    <div>
      <label className="block text-sm font-medium text-navy">How much to sell</label>
      <div className="mt-1 grid grid-cols-3 gap-2">
        {[
          { m: 'all', label: 'Whole position', hint: 'Exit the holding' },
          { m: 'part', label: 'Part of it', hint: 'You set the shares' },
          { m: 'vote', label: 'Voters decide', hint: 'Average of Sell votes' },
        ].map((opt) => (
          <button
            key={opt.m}
            type="button"
            onClick={() => setForm({ ...form, sellMode: opt.m })}
            className={`rounded-lg border px-3 py-2 text-left text-sm transition ${
              form.sellMode === opt.m
                ? 'border-gold bg-gold-100/40 ring-1 ring-gold'
                : 'border-navy-100 bg-white hover:bg-navy-50'
            }`}
          >
            <div className="font-semibold text-navy">{opt.label}</div>
            <div className="text-xs text-navy-400">{opt.hint}</div>
          </button>
        ))}
      </div>
      {form.sellMode === 'vote' && (
        <p className="mt-2 text-xs text-navy-400">
          Each member who votes Sell says how many shares to sell. If the vote
          passes, we sell the average.
          {heldShares != null
            ? ` We hold ${heldShares.toLocaleString()} shares${
                held?.marketValue != null ? ` (${usd(held.marketValue)})` : ''
              }.`
            : ''}
        </p>
      )}
      {form.sellMode === 'part' && (
        <div className="mt-2">
          <label className="block text-sm font-medium text-navy">
            Shares to sell <span className="text-red-600">*</span>
          </label>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={heldShares && heldShares > 1 ? heldShares - 1 : undefined}
            step={1}
            required
            value={form.sellShares}
            onChange={(e) => setForm({ ...form, sellShares: e.target.value })}
            placeholder={heldShares != null ? `1 – ${heldShares}` : 'e.g. 25'}
            className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
          />
          <p className="mt-1 text-xs text-navy-400">
            {heldShares != null
              ? `We hold ${heldShares.toLocaleString()} shares${
                  held?.marketValue != null ? ` (${usd(held.marketValue)})` : ''
                }.`
              : ''}
            {price && n > 0 ? ` About $${Math.round(n * price).toLocaleString()} at today's price.` : ''}
          </p>
        </div>
      )}
    </div>
  );
}

function SessionCard({ session: s, onClick }) {
  const isOpen = s.status === 'open';
  return (
    <button
      onClick={onClick}
      className="flex w-full items-start gap-5 border-t border-navy/10 py-4 text-left transition hover:bg-white/70"
    >
      <span className="w-16 shrink-0 pt-0.5 font-serif text-2xl font-medium leading-none text-navy">
        {s.ticker}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <span className={`text-[11px] uppercase tracking-[0.14em] ${isOpen ? 'text-emerald-700' : 'text-navy-400'}`}>
            {isOpen ? 'Live' : 'Closed'}
          </span>
          {s._count && (
            <span className="text-xs text-navy-400">
              {s._count.ballots} {s._count.ballots === 1 ? 'ballot' : 'ballots'}
            </span>
          )}
        </div>
        {s.kind === 'sell' && (
          <div className="mt-1 text-xs font-semibold text-red-700">{sellLabel(s)}</div>
        )}
        {s.title && <div className="mt-1 text-[15px] text-navy">{s.title}</div>}
        <div className="mt-0.5 text-xs text-navy-400">
          {s.creator?.name} · {format(new Date(s.createdAt), 'MMM d, yyyy')}
          {isOpen && (
            <span className="text-emerald-700">
              {' '}
              · closes {formatDistanceToNow(new Date(s.deadline), { addSuffix: true })}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

// ── Session detail view ──────────────────────────────────────────────

const BUY_MIN = 1500;
const BUY_MAX = 25000;

// Copies the numbered link, which always means this vote. The ticker form
// moves on to the next vote on the same name.
function CopyVoteLink({ id }) {
  const [label, setLabel] = useState('Copy link');
  async function copy() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/votes/${id}`);
      setLabel('Copied');
    } catch {
      setLabel('Copy failed');
    }
    setTimeout(() => setLabel('Copy link'), 2000);
  }
  return (
    <Button variant="outline" onClick={copy}>
      <Link2 className="h-4 w-4" />
      {label}
    </Button>
  );
}

function SessionDetail({ session, onBack, onRefresh, onClose, onDelete }) {
  const { user, isAdmin } = useAuth();
  const [ballotAction, setBallotAction] = useState('');
  const [ballotNote, setBallotNote] = useState('');
  const [ballotAmount, setBallotAmount] = useState('');
  const [ballotShares, setBallotShares] = useState('');
  const [ballotError, setBallotError] = useState('');
  const [casting, setCasting] = useState(false);
  // One PDFModal mount per session detail view. Falsy `selectedPdf`
  // keeps the modal unmounted entirely (PDFModal also returns null on
  // a falsy url, but skipping the JSX is the cheaper short-circuit).
  const [selectedPdf, setSelectedPdf] = useState(null);
  const [sendingDocusign, setSendingDocusign] = useState(false);
  const [docusignError, setDocusignError] = useState('');
  const isOpen = session.status === 'open' && !isPast(new Date(session.deadline));
  const tally = session.tally;
  // A fixed-amount buy session: members ratify the pinned figure rather
  // than proposing their own, so the ballot drops the amount box and the
  // choices collapse to Buy / No.
  const isFixed = session.kind === 'buy' && session.amountMode === 'fixed';
  const sharesVote = session.kind === 'sell' && session.amountMode === 'vote';

  async function sendDocusign() {
    setDocusignError('');
    setSendingDocusign(true);
    try {
      await api.post(`/docusign/sessions/${session.id}/send`);
      onRefresh();
    } catch (err) {
      setDocusignError(
        err.response?.data?.error || 'Failed to send trade confirmation'
      );
    } finally {
      setSendingDocusign(false);
    }
  }

  useEffect(() => {
    if (session.myBallot) {
      setBallotAction(session.myBallot.action);
      setBallotNote(session.myBallot.note || '');
      setBallotAmount(
        session.myBallot.investmentAmount != null
          ? String(session.myBallot.investmentAmount)
          : ''
      );
      setBallotShares(
        session.myBallot.sellShares != null ? String(session.myBallot.sellShares) : ''
      );
    }
  }, [session.myBallot]);

  async function castBallot(e) {
    e.preventDefault();
    setBallotError('');
    // Client-side guard mirrors the server. The server is still the source
    // of truth and will reject anything out of range. Fixed sessions carry
    // no per-voter amount, so there's nothing to validate there.
    if (ballotAction === 'Buy' && !isFixed) {
      const n = Number(ballotAmount);
      if (!Number.isFinite(n) || n < BUY_MIN || n > BUY_MAX) {
        setBallotError(`Enter a Buy amount between $${BUY_MIN.toLocaleString()} and $${BUY_MAX.toLocaleString()}`);
        return;
      }
    }
    if (sharesVote && ballotAction === 'Sell') {
      const n = Number(ballotShares);
      if (!Number.isInteger(n) || n <= 0) {
        setBallotError('Enter how many shares to sell (a whole number)');
        return;
      }
      if (session.heldShares != null && n > session.heldShares) {
        setBallotError(`We only hold ${session.heldShares.toLocaleString()} shares`);
        return;
      }
    }
    setCasting(true);
    try {
      await api.post(`/votes/${session.id}/ballot`, {
        action: ballotAction,
        note: ballotNote || null,
        investmentAmount: ballotAction === 'Buy' && !isFixed ? Number(ballotAmount) : null,
        sellShares: sharesVote && ballotAction === 'Sell' ? Number(ballotShares) : null,
      });
      onRefresh();
    } catch (err) {
      setBallotError(err.response?.data?.error || 'Failed to submit ballot');
    } finally {
      setCasting(false);
    }
  }

  return (
    <>
      <button onClick={onBack} className="mb-4 flex items-center gap-1 text-sm font-semibold text-navy-400 hover:text-navy">
        <ArrowLeft className="h-4 w-4" />
        Back to all sessions
      </button>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-serif text-4xl font-medium tracking-tight text-navy md:text-5xl">
              {session.ticker}
            </h1>
            {isOpen ? (
              <span className="text-sm text-emerald-700">
                Live · closes {formatDistanceToNow(new Date(session.deadline), { addSuffix: true })}
              </span>
            ) : (
              <span className="text-sm text-navy-400">Closed</span>
            )}
          </div>
          {session.title && <p className="mt-1 text-sm text-navy-400">{session.title}</p>}
          <div className="mt-1 text-xs text-navy-400">
            Started by {session.creator?.name} • {format(new Date(session.createdAt), 'MMM d, yyyy h:mm a')}
          </div>
        </div>
        <div className="flex gap-2">
          <CopyVoteLink id={session.id} />
          <AdminOnly>
            {isOpen && (
              <Button variant="outline" onClick={() => onClose(session.id)}>
                Close Early
              </Button>
            )}
            <Button variant="danger" onClick={() => { onDelete(session.id); onBack(); }}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </AdminOnly>
        </div>
      </div>

      {session.pitch && (
        <Card className="mb-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs uppercase text-navy-400">Attached Pitch</div>
              <div className="mt-1 font-bold text-navy">{session.pitch.ticker} — {session.pitch.pitcherName}</div>
              <div className="text-xs text-navy-400">
                {format(new Date(session.pitch.date), 'MMM d, yyyy')}
              </div>
            </div>
            {session.pitch.slideshowUrl && (
              <button
                type="button"
                onClick={() =>
                  setSelectedPdf({
                    url: session.pitch.slideshowUrl,
                    title: `${session.pitch.ticker} slideshow`,
                  })
                }
                className="text-sm font-semibold text-gold-700 underline"
              >
                View Slideshow →
              </button>
            )}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Tally */}
        <Card title="Weighted Tally">
          <TallyDisplay
            tally={tally}
            isOpen={isOpen}
            ticker={session.ticker}
            position={session.position}
          />
        </Card>

        {/* Cast ballot (if open) */}
        {isOpen && (
          <Card title={session.myBallot ? 'Change Your Vote' : 'Cast Your Vote'}>
            <form onSubmit={castBallot} className="space-y-4">
              {/* Fixed sessions show the pinned figure up front — the vote is
                  a yes/no on this exact dollar amount. */}
              {isFixed && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2 text-sm text-navy">
                  Proposed allocation:{' '}
                  <span className="font-bold text-emerald-800">
                    ${Number(session.fixedAmount).toLocaleString()}
                  </span>
                  . Vote Buy to approve, or No.
                </div>
              )}
              <div
                className={`grid gap-2 ${
                  session.kind === 'sell' || isFixed ? 'grid-cols-2' : 'grid-cols-3'
                }`}
              >
                {(session.kind === 'sell'
                  ? SELL_ACTIONS
                  : isFixed
                    ? FIXED_ACTIONS
                    : Object.keys(ACTION_META)
                ).map((a) => {
                  const meta = ACTION_META[a];
                  const Icon = meta.icon;
                  const selected = ballotAction === a;
                  return (
                    <button
                      key={a}
                      type="button"
                      onClick={() => {
                        setBallotAction(a);
                        setBallotError('');
                      }}
                      className={`flex flex-col items-center gap-1 rounded-lg border px-3 py-3 text-sm font-semibold transition ${
                        selected
                          ? `${meta.badge} ring-2`
                          : 'border-navy-100 bg-white text-navy hover:bg-navy-50'
                      }`}
                    >
                      <Icon className="h-5 w-5" />
                      {isFixed ? FIXED_ACTION_LABEL[a] : a}
                      {session.kind === 'sell' && (
                        <span className="text-[10px] font-normal text-navy-400">
                          {a === 'Sell' ? sellLabel(session) : SELL_ACTION_DESC[a]}
                        </span>
                      )}
                      {isFixed && (
                        <span className="text-[10px] font-normal text-navy-400">
                          {FIXED_ACTION_DESC[a]}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Amount input only appears when Buy is selected in an
                  average-mode session. Required field, constrained to the
                  server's accepted band. */}
              {ballotAction === 'Buy' && !isFixed && (
                <div>
                  <label className="block text-sm font-medium text-navy">
                    Proposed allocation <span className="text-red-600">*</span>
                  </label>
                  <div className="mt-1 flex items-center">
                    <span className="rounded-l-lg border border-r-0 border-navy-100 bg-navy-50 px-3 py-2 text-sm font-semibold text-navy-400">
                      $
                    </span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={BUY_MIN}
                      max={BUY_MAX}
                      step={100}
                      required
                      value={ballotAmount}
                      onChange={(e) => {
                        setBallotAmount(e.target.value);
                        setBallotError('');
                      }}
                      placeholder={`${BUY_MIN.toLocaleString()} – ${BUY_MAX.toLocaleString()}`}
                      className="w-full rounded-r-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
                    />
                  </div>
                  <p className="mt-1 text-xs text-navy-400">
                    How much should the fund allocate? Whole dollars,
                    ${BUY_MIN.toLocaleString()}–${BUY_MAX.toLocaleString()}.
                    President, Director of Research and CIO amounts count
                    double in the average.
                  </p>
                </div>
              )}

              {/* Voter-sized sell vote: a Sell ballot names a share count. */}
              {sharesVote && ballotAction === 'Sell' && (
                <div>
                  <label className="block text-sm font-medium text-navy">
                    Shares to sell <span className="text-red-600">*</span>
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={session.heldShares ?? undefined}
                    step={1}
                    required
                    value={ballotShares}
                    onChange={(e) => {
                      setBallotShares(e.target.value);
                      setBallotError('');
                    }}
                    placeholder={session.heldShares != null ? `1 – ${session.heldShares}` : 'e.g. 25'}
                    className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
                  />
                  {sellValueText(ballotShares, session.position) && (
                    <p className="mt-1 text-sm font-semibold text-red-800">
                      {sellValueText(ballotShares, session.position)}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-navy-400">
                    {session.position
                      ? `We hold ${positionText(session.position)}. `
                      : session.heldShares != null
                        ? `We hold ${session.heldShares.toLocaleString()} shares. `
                        : ''}
                    If the vote passes, we sell the average of the Sell votes.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-navy">Note (optional)</label>
                <textarea
                  rows={3}
                  value={ballotNote}
                  onChange={(e) => setBallotNote(e.target.value)}
                  placeholder="Why this decision?"
                  className="mt-1 w-full rounded-lg border border-navy-100 px-3 py-2 text-sm focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold"
                />
              </div>

              {ballotError && (
                <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                  {ballotError}
                </div>
              )}

              <Button type="submit" disabled={!ballotAction || casting} className="w-full">
                {casting ? 'Submitting…' : session.myBallot ? 'Update Vote' : 'Submit Vote'}
              </Button>
            </form>
          </Card>
        )}

        {/* Final decision (if closed) */}
        {!isOpen && tally && (
          <Card title="Final Decision">
            <div className="flex flex-col items-center py-6">
              <ActionBadge action={tally.finalDecision} large />
              {tally.isTied && (
                <div className="mt-2 text-xs text-gold-700 font-semibold">
                  Tied — defaulted to Hold
                </div>
              )}
              <div className="mt-3 text-sm text-navy-400">
                {tally.totalWeightedVotes} of {tally.maxWeightedVotes} weighted votes cast
              </div>
            </div>
            {/* AI recap of the session. Generated server-side the first
                time someone opens the session after it closed. */}
            {session.synthesis && (
              <div className="mt-2 rounded-lg border border-gold-200 bg-gold-100/30 p-3">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider text-gold-800">
                  AI Recap
                </div>
                <p className="text-sm leading-relaxed text-navy">
                  {session.synthesis}
                </p>
              </div>
            )}

            {/* DocuSign trade-confirmation panel — only shown when the
                club actually voted Buy. The admin sends the envelope;
                the rest of the membership just sees the status. */}
            {tally.finalDecision === 'Buy' && (
              <DocusignPanel
                session={session}
                canSend={isAdmin}
                sending={sendingDocusign}
                error={docusignError}
                onSend={sendDocusign}
                onRefresh={onRefresh}
              />
            )}
          </Card>
        )}
      </div>

      {/* Ballots list — live visibility */}
      <div className="mt-4">
        <Card title={`Ballots (${session.ballots.length})`}>
          {session.ballots.length === 0 ? (
            <div className="py-6 text-center text-navy-400">No ballots cast yet.</div>
          ) : (
            <ul className="divide-y divide-navy-50">
              {session.ballots.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-navy">{b.user.name}</span>
                      <RoleBadge role={b.user.role} />
                      {(b.user.role === 'President' || b.user.role === 'CIO') && (
                        <span className="text-[10px] text-navy-400">(1 vote)</span>
                      )}
                      {b.action === 'Buy' && b.investmentAmount != null && (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                          ${b.investmentAmount.toLocaleString()}
                        </span>
                      )}
                      {b.action === 'Sell' && b.sellShares != null && (
                        <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-800">
                          {b.sellShares.toLocaleString()} sh
                          {session.position?.price ? ` · ${usd(b.sellShares * session.position.price)}` : ''}
                        </span>
                      )}
                    </div>
                    {b.note && <p className="mt-1 text-sm text-navy-400">{b.note}</p>}
                  </div>
                  <ActionBadge action={b.action} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {selectedPdf && (
        <PDFModal
          url={selectedPdf.url}
          title={selectedPdf.title}
          onClose={() => setSelectedPdf(null)}
        />
      )}
    </>
  );
}

// ── DocuSign trade-confirmation panel ────────────────────────────────

// Renders inside the Final Decision card when the club voted Buy. Three
// states: no envelope (admin sees a Send button, others see nothing yet),
// envelope sent (everyone sees a status pill + frozen trade context), or
// envelope completed (signed pill + completion date).
function DocusignPanel({ session, canSend, sending, error, onSend, onRefresh }) {
  const status = session.docusignStatus;
  const ctx = session.docusignTradeContext;
  const [diag, setDiag] = useState(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [banking, setBanking] = useState(false);
  const [bankResult, setBankResult] = useState(null);

  async function runDiagnose() {
    setDiagLoading(true);
    try {
      const { data } = await api.get('/docusign/diagnose');
      setDiag(data);
    } catch (err) {
      setDiag({ error: err.response?.data?.error || err.message });
    } finally {
      setDiagLoading(false);
    }
  }

  async function bankCalls() {
    setBanking(true);
    setBankResult(null);
    try {
      const { data } = await api.post('/docusign/bank-calls?count=25');
      setBankResult(data);
    } catch (err) {
      setBankResult({ error: err.response?.data?.error || err.message });
    } finally {
      setBanking(false);
    }
  }

  async function refreshEnvelopeStatus() {
    setRefreshing(true);
    try {
      await api.get(`/docusign/sessions/${session.id}/refresh`);
      onRefresh?.();
    } catch (err) {
      // Swallow — server-side error already logged; UI just doesn't update.
      console.warn('docusign refresh failed:', err.message);
    } finally {
      setRefreshing(false);
    }
  }

  if (!session.docusignEnvelopeId) {
    if (!canSend) return null;
    return (
      <div className="mt-3 rounded-lg border border-navy-100 bg-white p-3">
        <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-navy-400">
          Trade confirmation
        </div>
        <p className="mb-3 text-xs text-navy-400">
          Sends a DocuSign envelope to the configured signer with the
          ticker, share count, and live quote pre-filled.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={onSend} disabled={sending}>
            {sending ? 'Sending…' : 'Send trade confirmation'}
          </Button>
          <button
            type="button"
            onClick={runDiagnose}
            disabled={diagLoading}
            className="text-xs font-semibold text-navy-400 underline hover:text-navy"
          >
            {diagLoading ? 'Checking…' : 'Run diagnose'}
          </button>
          <button
            type="button"
            onClick={bankCalls}
            disabled={banking}
            className="text-xs font-semibold text-navy-400 underline hover:text-navy"
          >
            {banking ? 'Banking…' : 'Bank 25 API calls'}
          </button>
        </div>
        {error && (
          <div className="mt-2 text-xs font-semibold text-red-700">{error}</div>
        )}
        {diag && (
          <pre className="mt-3 max-h-80 overflow-auto rounded-md bg-navy-50 p-2 text-[11px] leading-snug text-navy">
            {JSON.stringify(diag, null, 2)}
          </pre>
        )}
        {bankResult && (
          <div className="mt-2 rounded-md bg-emerald-50 p-2 text-xs text-emerald-800">
            {bankResult.error
              ? `Failed: ${bankResult.error}`
              : `Banked ${bankResult.succeeded}/${bankResult.requested} calls (${bankResult.failed} failed). Check DocuSign's API Activity counter in ~1 min.`}
          </div>
        )}
      </div>
    );
  }

  const pillTone =
    status === 'completed'
      ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
      : status === 'declined' || status === 'voided'
      ? 'bg-red-100 text-red-800 border-red-200'
      : 'bg-gold-100 text-gold-800 border-gold-300';
  const pillLabel =
    status === 'completed'
      ? 'Signed'
      : status === 'declined'
      ? 'Declined'
      : status === 'voided'
      ? 'Voided'
      : 'Awaiting signature';

  return (
    <div className="mt-3 rounded-lg border border-navy-100 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px] font-bold uppercase tracking-wider text-navy-400">
          Trade confirmation
        </div>
        <div className="flex items-center gap-2">
          {canSend && (
            <button
              type="button"
              onClick={refreshEnvelopeStatus}
              disabled={refreshing}
              className="text-[10px] font-semibold text-navy-400 underline hover:text-navy"
            >
              {refreshing ? 'Refreshing…' : 'Refresh status'}
            </button>
          )}
          <span
            className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${pillTone}`}
          >
            {pillLabel}
          </span>
        </div>
      </div>
      {ctx && (
        <div className="mt-2 text-xs text-navy-400">
          {ctx.shares} share{ctx.shares === 1 ? '' : 's'} of {ctx.ticker} at $
          {Number(ctx.pricePerShare).toFixed(2)} · $
          {Number(ctx.totalCost).toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}{' '}
          total
        </div>
      )}
      {session.docusignSentAt && (
        <div className="mt-1 text-xs text-navy-400">
          Sent {format(new Date(session.docusignSentAt), 'MMM d, yyyy h:mm a')}
          {' '}to the template signatories
          {status === 'completed' && session.docusignCompletedAt && (
            <>
              {' '}
              · signed{' '}
              {format(
                new Date(session.docusignCompletedAt),
                'MMM d, yyyy h:mm a'
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ── Tally display ────────────────────────────────────────────────────

function TallyDisplay({ tally, isOpen, ticker, position }) {
  // Live quote for the share-count math in the Proposed Buy block. We
  // keep this hook unconditional so it runs in stable order; the body
  // bails out if there's no ticker or no Buy ballots to size.
  const [quote, setQuote] = useState({ status: 'idle', price: null });
  useEffect(() => {
    const t = (ticker || '').trim().toUpperCase();
    if (!t || !tally?.buyAmountStats) {
      setQuote({ status: 'idle', price: null });
      return;
    }
    let cancelled = false;
    setQuote({ status: 'loading', price: null });
    api
      .get(`/holdings/info/${encodeURIComponent(t)}`)
      .then((res) => {
        if (cancelled) return;
        const p = Number(res.data?.price);
        setQuote(
          Number.isFinite(p) && p > 0
            ? { status: 'ok', price: p }
            : { status: 'error', price: null }
        );
      })
      .catch(() => {
        if (!cancelled) setQuote({ status: 'error', price: null });
      });
    return () => {
      cancelled = true;
    };
  }, [ticker, tally?.buyAmountStats]);

  if (!tally) return null;
  const {
    memberCounts,
    memberTotal,
    generalBodyDecision,
    generalBodyWeight,
    generalBodyBlocWeight = 3,
    leadershipVotes = [],
    maxWeightedVotes = generalBodyBlocWeight + 2,
    weights,
    buyAmountStats,
  } = tally;

  const barTotal = Math.max(weights.Buy + weights.Hold + weights.Sell, 1);

  return (
    <div className="space-y-4">
      {/* Weight bar */}
      <div>
        <div className="mb-1 text-xs uppercase text-navy-400">
          Weighted Votes (max {maxWeightedVotes})
        </div>
        <div className="flex h-8 overflow-hidden rounded-lg border border-navy-100">
          {weights.Buy > 0 && (
            <div
              className="flex items-center justify-center bg-emerald-500 text-xs font-bold text-white"
              style={{ width: `${(weights.Buy / barTotal) * 100}%` }}
            >
              Buy {weights.Buy}
            </div>
          )}
          {weights.Hold > 0 && (
            <div
              className="flex items-center justify-center bg-gold text-xs font-bold text-navy"
              style={{ width: `${(weights.Hold / barTotal) * 100}%` }}
            >
              Hold {weights.Hold}
            </div>
          )}
          {weights.Sell > 0 && (
            <div
              className="flex items-center justify-center bg-red-500 text-xs font-bold text-white"
              style={{ width: `${(weights.Sell / barTotal) * 100}%` }}
            >
              Sell {weights.Sell}
            </div>
          )}
          {barTotal === 0 && (
            <div className="flex flex-1 items-center justify-center bg-navy-50 text-xs text-navy-400">
              No votes yet
            </div>
          )}
        </div>
      </div>

      {/* General body */}
      <div className="rounded-lg border border-navy-100 p-3">
        <div className="text-xs font-semibold uppercase text-navy-400">
          General Body (worth {generalBodyBlocWeight} votes)
        </div>
        <div className="mt-2 flex gap-4 text-sm">
          <span className="text-emerald-700 font-semibold">Buy {memberCounts.Buy}</span>
          <span className="text-gold-700 font-semibold">Hold {memberCounts.Hold}</span>
          <span className="text-red-700 font-semibold">Sell {memberCounts.Sell}</span>
        </div>
        <div className="mt-1 text-xs text-navy-400">
          {memberTotal} member(s) voted →{' '}
          {generalBodyDecision ? (
            <span className="font-bold">
              Majority: {generalBodyDecision} ({generalBodyWeight} votes)
            </span>
          ) : memberTotal === 0 ? (
            'Awaiting votes'
          ) : (
            <span className="font-bold text-gold-700">Tied — 0 votes contributed</span>
          )}
        </div>
      </div>

      {/* Leadership — Presidents & CIO */}
      <div className="rounded-lg border border-navy-100 p-3">
        <div className="text-xs font-semibold uppercase text-navy-400">
          Leadership (1 vote each · Presidents & CIO)
        </div>
        {leadershipVotes.length === 0 ? (
          <div className="mt-2 text-xs text-navy-400">
            {isOpen ? 'No leadership votes yet' : 'No leadership votes cast'}
          </div>
        ) : (
          <ul className="mt-2 space-y-1">
            {leadershipVotes.map((lv) => (
              <li key={lv.userId} className="flex items-center justify-between text-sm">
                <span className="text-navy">
                  {lv.name}
                  {lv.role && (
                    <span className="ml-1 text-[10px] uppercase text-navy-400">
                      · {lv.role}
                    </span>
                  )}
                </span>
                <div className="flex items-center gap-2">
                  {lv.action === 'Buy' && lv.investmentAmount != null && (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                      ${lv.investmentAmount.toLocaleString()}
                    </span>
                  )}
                  {lv.action === 'Sell' && lv.sellShares != null && (
                    <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-800">
                      {lv.sellShares.toLocaleString()} sh
                      {position?.price ? ` · ${usd(lv.sellShares * position.price)}` : ''}
                    </span>
                  )}
                  <ActionBadge action={lv.action} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Voter-sized sell: average / range of the Sell ballots' shares. */}
      {tally?.sellShareStats && (
        <div className="rounded-lg border border-red-200 bg-red-50/40 p-3">
          <div className="text-xs font-semibold uppercase text-red-800">Proposed sale</div>
          <div className="mt-2 flex items-baseline gap-3">
            <div className="text-2xl font-bold tabular-nums text-red-800">
              {tally.sellShareStats.avg.toLocaleString()} sh
            </div>
            <div className="text-xs text-navy-400">
              average across {tally.sellShareStats.count} Sell ballot
              {tally.sellShareStats.count === 1 ? '' : 's'}
            </div>
          </div>
          <div className="mt-1 text-xs text-navy-400">
            Range: {tally.sellShareStats.min.toLocaleString()} – {tally.sellShareStats.max.toLocaleString()} sh
          </div>
          {sellValueText(tally.sellShareStats.avg, position) && (
            <div className="mt-2 text-sm font-semibold text-red-800">
              {sellValueText(tally.sellShareStats.avg, position)}
            </div>
          )}
          {position && (
            <div className="mt-1 text-xs text-navy-400">Position: {positionText(position)}</div>
          )}
        </div>
      )}

      {/* Proposed Buy allocation — average / range from Buy ballots,
          plus a live share-count sizing against the current quote. */}
      {buyAmountStats && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3">
          <div className="text-xs font-semibold uppercase text-emerald-800">
            Proposed Buy allocation
          </div>
          <div className="mt-2 flex items-baseline gap-3">
            <div className="text-2xl font-bold tabular-nums text-emerald-800">
              ${Math.round(buyAmountStats.avg).toLocaleString()}
            </div>
            <div className="text-xs text-navy-400">
              {buyAmountStats.fixed
                ? 'fixed — ratified by '
                : buyAmountStats.amountWeighted
                  ? 'weighted average across '
                  : 'average across '}
              {buyAmountStats.count} Buy {buyAmountStats.fixed ? 'vote' : 'ballot'}
              {buyAmountStats.count === 1 ? '' : 's'}
            </div>
          </div>
          {!buyAmountStats.fixed && (
            <div className="mt-1 text-xs text-navy-400">
              Range: ${buyAmountStats.min.toLocaleString()} – ${buyAmountStats.max.toLocaleString()}
              {buyAmountStats.amountWeighted
                ? ' · President, Director of Research and CIO amounts count double'
                : ''}
            </div>
          )}

          {/* Share sizing — rounds to the nearest whole share at the
              live quote and shows the resulting dollar cost so any
              over/underrun vs. the proposed buy is visible. */}
          <div className="mt-3 border-t border-emerald-200 pt-3">
            {quote.status === 'loading' && (
              <div className="text-xs text-navy-400">
                Pulling {ticker} quote…
              </div>
            )}
            {quote.status === 'error' && (
              <div className="text-xs text-navy-400">
                Couldn't pull a live quote for {ticker}.
              </div>
            )}
            {quote.status === 'ok' && (() => {
              const shares = Math.round(buyAmountStats.avg / quote.price);
              const cost = shares * quote.price;
              const delta = cost - buyAmountStats.avg;
              return (
                <>
                  <div className="flex items-baseline gap-3">
                    <div className="text-lg font-bold tabular-nums text-emerald-800">
                      {shares.toLocaleString()} share{shares === 1 ? '' : 's'}
                    </div>
                    <div className="text-xs text-navy-400">
                      at ${quote.price.toFixed(2)} / share
                    </div>
                  </div>
                  <div className="mt-1 text-xs text-navy-400">
                    ≈ ${cost.toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    ({delta >= 0 ? '+' : '−'}$
                    {Math.abs(delta).toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    vs. proposed)
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Editorial helpers (masthead + section kicker) ─────────────────────

function VotesMasthead({ openSessions, closedSessions }) {
  const totalThisMonth = closedSessions.filter((s) => {
    const d = new Date(s.closedAt || s.createdAt);
    const now = new Date();
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  }).length;
  const nextDeadline = openSessions[0]?.deadline
    ? new Date(openSessions[0].deadline)
    : null;

  return (
    <EditorialMasthead
      stats={[
        {
          kicker: 'Open now',
          value: openSessions.length,
          sub:
            openSessions.length === 0
              ? 'No votes in progress'
              : `Active voting session${openSessions.length === 1 ? '' : 's'}`,
        },
        {
          kicker: 'This month',
          value: totalThisMonth,
          sub: `Decisions recorded in ${format(new Date(), 'MMMM')}`,
        },
        {
          kicker: 'Next deadline',
          value: nextDeadline ? formatDistanceToNow(nextDeadline, { addSuffix: true }) : '—',
          sub: nextDeadline
            ? `${openSessions[0].ticker} · ${format(nextDeadline, 'MMM d, h:mm a')}`
            : 'Nothing scheduled',
          big: false,
        },
      ]}
    />
  );
}

function SectionKicker({ label, count }) {
  return (
    <div className="flex items-baseline gap-3">
      <h2 className="font-serif text-2xl font-medium tracking-tight text-navy">{label}</h2>
      {count != null && count > 0 && (
        <span className="text-sm tabular-nums text-navy-400">{count}</span>
      )}
    </div>
  );
}
