const db = require('../config/db');

const MIN_PROB      = 0.65;
const MAX_EVENTS    = 500;
const MAX_PER_MATCH = 10;
const ALLOWED_DAYS  = new Set([1, 7, 14]);

// Devigging 3-drożny (1X2)
function prob3(odds, o2, o3) {
  const p  = odds > 0 ? 1 / parseFloat(odds) : null;
  const q2 = o2   > 0 ? 1 / parseFloat(o2)   : null;
  const q3 = o3   > 0 ? 1 / parseFloat(o3)   : null;
  if (!p || !q2 || !q3) return null;
  return p / (p + q2 + q3);
}

// Poisson P(X > n) — dla prognoz rogów i kartek
function poissonPmf(lambda, k) {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let fact = 1;
  for (let i = 2; i <= k; i++) fact *= i;
  return (Math.pow(lambda, k) * Math.exp(-lambda)) / fact;
}
function poissonOver(lambda, n) {
  let p = 0;
  for (let i = 0; i <= n; i++) p += poissonPmf(lambda, i);
  return 1 - p;
}

// Devigging 2-drożny (O/U, BTTS)
function prob2(odds, oddsOther) {
  const p = odds      > 0 ? 1 / parseFloat(odds)      : null;
  const q = oddsOther > 0 ? 1 / parseFloat(oddsOther) : null;
  if (!p || !q) return null;
  return p / (p + q);
}

// GET /api/insights?mode=stats|odds&days=1|7|14
const getInsights = async (req, res, next) => {
  try {
    const daysRaw = parseInt(req.query.days, 10);
    const days = ALLOWED_DAYS.has(daysRaw) ? daysRaw : 14;
    const mode = req.query.mode === 'odds' ? 'odds' : 'stats';

    const { rows } = await db.query(`
      WITH upcoming AS (
        SELECT
          m.id, m.match_date, m.home_team_id, m.away_team_id,
          l.id         AS league_id,
          l.name       AS league_name,
          l.logo_url   AS league_logo,
          ht.name      AS home_team,
          ht.logo_url  AS home_logo,
          awt.name     AS away_team,
          awt.logo_url AS away_logo,
          -- Średnie kursów (do deviggingu)
          AVG(NULLIF(o.home_win::float,  0)) AS avg_hw,
          AVG(NULLIF(o.draw::float,      0)) AS avg_d,
          AVG(NULLIF(o.away_win::float,  0)) AS avg_aw,
          AVG(NULLIF(o.over_15::float,   0)) AS avg_o15,
          AVG(NULLIF(o.under_15::float,  0)) AS avg_u15,
          AVG(NULLIF(o.over_25::float,   0)) AS avg_o25,
          AVG(NULLIF(o.under_25::float,  0)) AS avg_u25,
          AVG(NULLIF(o.btts_yes::float,  0)) AS avg_by,
          AVG(NULLIF(o.btts_no::float,   0)) AS avg_bn,
          -- Najlepsze kursy (dla gracza)
          MAX(NULLIF(o.over_15::float,  0)) AS best_o15,
          MAX(NULLIF(o.over_25::float,  0)) AS best_o25,
          MAX(NULLIF(o.under_25::float, 0)) AS best_u25,
          MAX(NULLIF(o.btts_yes::float, 0)) AS best_by,
          MAX(NULLIF(o.btts_no::float,  0)) AS best_bn,
          MAX(NULLIF(o.home_win::float, 0)) AS best_hw,
          MAX(NULLIF(o.away_win::float, 0)) AS best_aw,
          MAX(NULLIF(o.dc_1x::float,    0)) AS best_dc1x,
          MAX(NULLIF(o.dc_x2::float,    0)) AS best_dcx2,
          MAX(NULLIF(o.dc_12::float,    0)) AS best_dc12
        FROM matches m
        JOIN teams   ht  ON m.home_team_id = ht.id
        JOIN teams   awt ON m.away_team_id = awt.id
        JOIN leagues l   ON m.league_id    = l.id
        LEFT JOIN odds o ON o.match_id     = m.id
        WHERE m.status IN ('NS', 'TBD', 'PST')
          AND m.match_date >= NOW()
          AND m.match_date <= NOW() + make_interval(days => $1)
        GROUP BY m.id, m.home_team_id, m.away_team_id,
                 l.id, l.name, l.logo_url,
                 ht.name, ht.logo_url,
                 awt.name, awt.logo_url
      ),
      all_team_ids AS (
        SELECT DISTINCT home_team_id AS tid FROM upcoming
        UNION
        SELECT DISTINCT away_team_id           FROM upcoming
      ),
      team_stats AS (
        SELECT
          tl.tid,
          ROUND(100.0 * SUM(CASE WHEN m.home_score > 0 AND m.away_score > 0 THEN 1 ELSE 0 END)
                / NULLIF(COUNT(*), 0), 0)::int  AS btts_pct,
          ROUND(100.0 * SUM(CASE WHEN (m.home_score + m.away_score) > 2 THEN 1 ELSE 0 END)
                / NULLIF(COUNT(*), 0), 0)::int  AS over25_pct,
          ROUND(100.0 * SUM(CASE WHEN (m.home_score + m.away_score) > 1 THEN 1 ELSE 0 END)
                / NULLIF(COUNT(*), 0), 0)::int  AS over15_pct,
          ROUND(100.0 * SUM(CASE WHEN (m.home_score + m.away_score) < 3 THEN 1 ELSE 0 END)
                / NULLIF(COUNT(*), 0), 0)::int  AS under25_pct,
          COUNT(*)::int AS played,
          ROUND(AVG(ms.corner_kicks)::numeric, 2)    AS avg_corners,
          ROUND(AVG(ms.yellow_cards)::numeric, 2)    AS avg_yellow_cards
        FROM all_team_ids tl
        CROSS JOIN LATERAL (
          SELECT * FROM matches
          WHERE (home_team_id = tl.tid OR away_team_id = tl.tid)
            AND status = 'FT'
          ORDER BY match_date DESC
          LIMIT 10
        ) m
        LEFT JOIN match_statistics ms ON ms.match_id = m.id AND ms.team_id = tl.tid
        GROUP BY tl.tid
      )
      SELECT
        u.*,
        hs.btts_pct     AS home_btts_pct,
        hs.over25_pct   AS home_over25_pct,
        hs.over15_pct   AS home_over15_pct,
        hs.under25_pct  AS home_under25_pct,
        hs.played              AS home_played,
        hs.avg_corners         AS home_avg_corners,
        hs.avg_yellow_cards    AS home_avg_yellow_cards,
        aws.btts_pct           AS away_btts_pct,
        aws.over25_pct         AS away_over25_pct,
        aws.over15_pct         AS away_over15_pct,
        aws.under25_pct        AS away_under25_pct,
        aws.played             AS away_played,
        aws.avg_corners        AS away_avg_corners,
        aws.avg_yellow_cards   AS away_avg_yellow_cards
      FROM upcoming u
      LEFT JOIN team_stats hs  ON hs.tid  = u.home_team_id
      LEFT JOIN team_stats aws ON aws.tid = u.away_team_id
      ORDER BY u.match_date ASC
    `, [days]);

    const events = [];

    if (mode === 'stats') {
      for (const r of rows) {
        if (r.home_played == null || r.away_played == null) continue;
        if (r.home_played < 3 || r.away_played < 3) continue;

        const base = {
          match_id:    r.id,
          match_date:  r.match_date,
          league_id:   r.league_id,
          league_name: r.league_name,
          league_logo: r.league_logo,
          home_team:   r.home_team,
          home_logo:   r.home_logo,
          away_team:   r.away_team,
          away_logo:   r.away_logo,
        };

        const combined = (a, b) => (((a ?? 0) + (b ?? 0)) / 2) / 100;
        const pBtts = combined(r.home_btts_pct,    r.away_btts_pct);
        const pO25  = combined(r.home_over25_pct,  r.away_over25_pct);
        const pO15  = combined(r.home_over15_pct,  r.away_over15_pct);
        const pU25  = combined(r.home_under25_pct, r.away_under25_pct);

        if (pBtts >= MIN_PROB)
          events.push({ ...base, market: 'btts_yes', label: 'Obie strzelą (BTTS)', probability: pBtts, best_odds: r.best_by });
        if (pO15 >= MIN_PROB)
          events.push({ ...base, market: 'over_15', label: 'Pow. 1.5 gola', probability: pO15, best_odds: r.best_o15 });
        if (pO25 >= MIN_PROB)
          events.push({ ...base, market: 'over_25', label: 'Pow. 2.5 gola', probability: pO25, best_odds: r.best_o25 });
        if (pU25 >= MIN_PROB)
          events.push({ ...base, market: 'under_25', label: 'Pon. 2.5 gola', probability: pU25, best_odds: r.best_u25 });

        // Rzuty rożne (model Poissona, suma obu drużyn)
        if (r.home_avg_corners != null && r.away_avg_corners != null) {
          const totalCorners = parseFloat(r.home_avg_corners) + parseFloat(r.away_avg_corners);
          if (totalCorners > 0) {
            const pO85 = poissonOver(totalCorners, 8);   // Over 8.5 (>=9)
            const pO95 = poissonOver(totalCorners, 9);   // Over 9.5 (>=10)
            const pO105 = poissonOver(totalCorners, 10); // Over 10.5 (>=11)
            if (pO105 >= MIN_PROB)
              events.push({ ...base, market: 'over_corners_105', label: 'Pow. 10.5 rogów', probability: pO105, best_odds: null });
            else if (pO95 >= MIN_PROB)
              events.push({ ...base, market: 'over_corners_95',  label: 'Pow. 9.5 rogów',  probability: pO95,  best_odds: null });
            else if (pO85 >= MIN_PROB)
              events.push({ ...base, market: 'over_corners_85',  label: 'Pow. 8.5 rogów',  probability: pO85,  best_odds: null });
          }
        }

        // Żółte kartki (model Poissona)
        if (r.home_avg_yellow_cards != null && r.away_avg_yellow_cards != null) {
          const totalCards = parseFloat(r.home_avg_yellow_cards) + parseFloat(r.away_avg_yellow_cards);
          if (totalCards > 0) {
            const pO25c = poissonOver(totalCards, 2);  // Over 2.5 (>=3)
            const pO35c = poissonOver(totalCards, 3);  // Over 3.5 (>=4)
            if (pO35c >= MIN_PROB)
              events.push({ ...base, market: 'over_cards_35', label: 'Pow. 3.5 kartek', probability: pO35c, best_odds: null });
            else if (pO25c >= MIN_PROB)
              events.push({ ...base, market: 'over_cards_25', label: 'Pow. 2.5 kartek', probability: pO25c, best_odds: null });
          }
        }
      }
    } else {
      // mode === 'odds': devigging kursów bukmacherskich
      for (const r of rows) {
        // Pomiń mecze bez kursów
        if (!r.avg_hw) continue;

        const base = {
          match_id:    r.id,
          match_date:  r.match_date,
          league_id:   r.league_id,
          league_name: r.league_name,
          league_logo: r.league_logo,
          home_team:   r.home_team,
          home_logo:   r.home_logo,
          away_team:   r.away_team,
          away_logo:   r.away_logo,
        };

        const ph = prob3(r.avg_hw, r.avg_d,  r.avg_aw);
        const pd = prob3(r.avg_d,  r.avg_hw, r.avg_aw);
        const pa = prob3(r.avg_aw, r.avg_d,  r.avg_hw);

        if (ph != null && ph >= MIN_PROB)
          events.push({ ...base, market: 'home_win', label: 'Wygrana gosp.', probability: ph, best_odds: r.best_hw });
        if (pa != null && pa >= MIN_PROB)
          events.push({ ...base, market: 'away_win', label: 'Wygrana gości', probability: pa, best_odds: r.best_aw });

        if (ph != null && pd != null && pa != null) {
          const p1x = ph + pd;
          const px2 = pd + pa;
          const p12 = ph + pa;
          if (p1x >= MIN_PROB && r.best_dc1x)
            events.push({ ...base, market: 'dc_1x', label: '1X (gosp./remis)', probability: p1x, best_odds: r.best_dc1x });
          if (px2 >= MIN_PROB && r.best_dcx2)
            events.push({ ...base, market: 'dc_x2', label: 'X2 (remis/gość)',  probability: px2, best_odds: r.best_dcx2 });
          if (p12 >= MIN_PROB && r.best_dc12)
            events.push({ ...base, market: 'dc_12', label: '12 (nie remis)',    probability: p12, best_odds: r.best_dc12 });
        }

        const po15 = prob2(r.avg_o15, r.avg_u15);
        if (po15 != null && po15 >= MIN_PROB)
          events.push({ ...base, market: 'over_15', label: 'Pow. 1.5 gola', probability: po15, best_odds: r.best_o15 });

        const po25 = prob2(r.avg_o25, r.avg_u25);
        const pu25 = prob2(r.avg_u25, r.avg_o25);
        if (po25 != null && po25 >= MIN_PROB)
          events.push({ ...base, market: 'over_25', label: 'Pow. 2.5 gola', probability: po25, best_odds: r.best_o25 });
        if (pu25 != null && pu25 >= MIN_PROB)
          events.push({ ...base, market: 'under_25', label: 'Pon. 2.5 gola', probability: pu25, best_odds: r.best_u25 });

        const pby = prob2(r.avg_by, r.avg_bn);
        const pbn = prob2(r.avg_bn, r.avg_by);
        if (pby != null && pby >= MIN_PROB)
          events.push({ ...base, market: 'btts_yes', label: 'Obie strzelą (BTTS)', probability: pby, best_odds: r.best_by });
        if (pbn != null && pbn >= MIN_PROB)
          events.push({ ...base, market: 'btts_no',  label: 'Obie nie strzelą',    probability: pbn, best_odds: r.best_bn });
      }
    }

    // ── Sortowanie: prawdopodobieństwo malejąco, data rosnąco jako tiebreaker ─
    events.sort((a, b) => {
      const diff = b.probability - a.probability;
      if (Math.abs(diff) > 0.005) return diff;
      return new Date(a.match_date) - new Date(b.match_date);
    });

    // ── Limit MAX_PER_MATCH zdarzeń na mecz ──────────────────────────────────
    const matchCount = {};
    const deduped = events.filter(e => {
      matchCount[e.match_id] = (matchCount[e.match_id] || 0) + 1;
      return matchCount[e.match_id] <= MAX_PER_MATCH;
    });

    res.json(
      deduped.slice(0, MAX_EVENTS).map(e => ({
        ...e,
        probability: Math.round(e.probability * 100),
        best_odds: e.best_odds ? parseFloat(e.best_odds).toFixed(2) : null,
      }))
    );
  } catch (err) {
    next(err);
  }
};

module.exports = { getInsights };
