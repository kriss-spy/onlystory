const STATUS_META = {
  operational: {
    label: 'Operational',
    shortLabel: 'OK',
    description: 'Endpoint responded cleanly with expected metadata.',
  },
  maintenance: {
    label: 'Maintenance',
    shortLabel: 'Maint.',
    description: 'Scheduled upstream maintenance window is currently active.',
  },
  degraded: {
    label: 'Degraded',
    shortLabel: 'Degraded',
    description:
      'Endpoint responded with elevated latency, partial issues, or fallback data.',
  },
  down: {
    label: 'Down',
    shortLabel: 'Down',
    description:
      'Endpoint failed to respond, timed out, or returned an error status.',
  },
};

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function statusMeta(status) {
  return STATUS_META[status] ?? STATUS_META.down;
}

function statusIconSvg(status) {
  switch (status) {
    case 'operational':
      return '<svg class="status-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.2 8.2 7.1 10.1 11 6.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case 'maintenance':
      return '<svg class="status-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 4.6v3.7l2.4 1.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case 'degraded':
      return '<svg class="status-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 2.2 14.2 13H1.8Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6.2v3.3M8 11.4v.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    default:
      return '<svg class="status-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.6 5.6 10.4 10.4M10.4 5.6 5.6 10.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  }
}

function formatUtcTimestamp(iso) {
  if (typeof iso !== 'string' || !iso) return 'Unknown';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function formatLatency(latencyMs) {
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs)) return '—';
  return `${Math.round(latencyMs)} ms`;
}

function formatHttpStatus(service) {
  if (typeof service.httpStatus === 'number') {
    return `HTTP ${service.httpStatus}`;
  }
  if (service.error && /timeout/i.test(service.error)) {
    return 'Timeout';
  }
  return service.error ? 'Network error' : '—';
}

function formatShortUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    const full = parsed.host + parsed.pathname;
    if (full.length <= 68) return full;
    return `${full.slice(0, 42)}…${full.slice(-22)}`;
  } catch {
    return String(urlString ?? '');
  }
}

function computeUptimeSummary(history, serviceId) {
  const points = [];
  for (const entry of history) {
    const sample = entry?.services?.[serviceId];
    if (!sample) continue;
    points.push({
      checkedAt: entry.checkedAt,
      status: sample.status ?? 'down',
      httpStatus: sample.httpStatus ?? null,
      latencyMs: sample.latencyMs ?? null,
    });
  }
  const total = points.length;
  if (total === 0) {
    return { points, total: 0, healthy: 0, percentLabel: '—' };
  }
  const healthy = points.filter(
    (p) => p.status === 'operational' || p.status === 'maintenance',
  ).length;
  const pct = (healthy / total) * 100;
  const percentLabel =
    pct === 100 || pct === 0 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`;
  return { points, total, healthy, percentLabel };
}

function renderStatusBadge(status) {
  const meta = statusMeta(status);
  return `<span class="badge badge-${escapeHtml(status)}">${statusIconSvg(status)}<span>${escapeHtml(meta.label)}</span></span>`;
}

function renderMaintenanceBanner(maintenance) {
  const baJp = maintenance?.baJp;
  if (!baJp || (baJp.state !== 'active' && baJp.state !== 'upcoming')) {
    return '';
  }
  const isActive = baJp.state === 'active';
  const title = isActive
    ? 'Blue Archive JP — Scheduled Maintenance Active'
    : 'Blue Archive JP — Upcoming Scheduled Maintenance';
  const badgeText = isActive ? 'Maintenance Active' : 'Upcoming Maintenance';
  const windowJst =
    baJp.startJst && baJp.endJst
      ? `${baJp.startJst} – ${baJp.endJst}`
      : baJp.endJst || baJp.startJst || 'Window announced by Yostar';
  const windowUtc =
    baJp.startIso && baJp.endIso
      ? `${formatUtcTimestamp(baJp.startIso)} – ${formatUtcTimestamp(baJp.endIso)}`
      : '';

  return `
    <section
      class="callout maintenance-callout maintenance-${escapeHtml(baJp.state)}"
      aria-labelledby="ba-jp-maintenance-heading"
    >
      <div class="callout-header">
        <div class="callout-title-row">
          ${statusIconSvg('maintenance')}
          <h2 id="ba-jp-maintenance-heading">${escapeHtml(title)}</h2>
        </div>
        <span class="badge badge-maintenance">${escapeHtml(badgeText)}</span>
      </div>
      <div class="maintenance-grid">
        <div>
          <span class="meta-label">Window (JST)</span>
          <strong class="mono">${escapeHtml(windowJst)}</strong>
        </div>
        ${
          windowUtc
            ? `<div>
          <span class="meta-label">Window (Local / UTC)</span>
          <strong
            class="mono"
            data-local-range-start="${escapeHtml(baJp.startIso)}"
            data-local-range-end="${escapeHtml(baJp.endIso)}"
          >${escapeHtml(windowUtc)}</strong>
        </div>`
            : ''
        }
        ${
          baJp.text
            ? `<div>
          <span class="meta-label">Yostar Notice</span>
          <span>${escapeHtml(baJp.text)}</span>
        </div>`
            : ''
        }
        ${
          baJp.latestClientVersion
            ? `<div>
          <span class="meta-label">Latest Client</span>
          <span class="mono">${escapeHtml(baJp.latestClientVersion)}</span>
        </div>`
            : ''
        }
      </div>
      <p class="callout-footnote">
        Yostar typically restricts JP server-info and patch-table endpoints during
        maintenance windows. Downloads and catalog sync resume once maintenance
        ends.
      </p>
    </section>`;
}

function renderHistoryStrip(service, history) {
  const { points, total, percentLabel } = computeUptimeSummary(
    history,
    service.id,
  );
  const visiblePoints = points.slice(-48);
  const bars = visiblePoints
    .map((point) => {
      const meta = statusMeta(point.status);
      const httpText =
        typeof point.httpStatus === 'number'
          ? `HTTP ${point.httpStatus}`
          : 'No HTTP status';
      const latencyText = formatLatency(point.latencyMs);
      const timeUtc = formatUtcTimestamp(point.checkedAt);
      const label = `${timeUtc} · ${meta.label} · ${httpText} · ${latencyText}`;
      return `<button
        type="button"
        class="history-bar history-${escapeHtml(point.status)}"
        title="${escapeHtml(label)}"
        aria-label="${escapeHtml(label)}"
        data-checked-at="${escapeHtml(point.checkedAt)}"
        data-status="${escapeHtml(meta.label)}"
        data-http="${escapeHtml(httpText)}"
        data-latency="${escapeHtml(latencyText)}"
      ></button>`;
    })
    .join('');

  const summaryText =
    total <= 1
      ? '1 check recorded so far; rolling history builds over time'
      : `${percentLabel} available over ${total} recent check${total === 1 ? '' : 's'}`;

  return `
    <div class="service-history" data-service-history="${escapeHtml(service.id)}">
      <div class="history-bars" role="group" aria-label="Recent check history for ${escapeHtml(service.name)}">
        ${bars}
      </div>
      <div class="history-meta">
        <span class="history-summary">${escapeHtml(summaryText)}</span>
        <span class="history-inspect" aria-live="polite">Select or hover a bar to inspect a check</span>
      </div>
    </div>`;
}

function renderServiceRow(service, history) {
  const detailParts = [];
  if (service.detail) detailParts.push(service.detail);
  if (
    service.error &&
    (!service.detail || !service.detail.includes(service.error))
  ) {
    detailParts.push(service.error);
  }
  const detailText = detailParts.join(' · ');
  const httpText = formatHttpStatus(service);
  const latencyText = formatLatency(service.latencyMs);

  return `
    <article class="service-row" data-service-id="${escapeHtml(service.id)}" data-status="${escapeHtml(service.status)}">
      <div class="service-main">
        <div class="service-identity">
          <div class="service-title-line">
            <h3>${escapeHtml(service.name)}</h3>
            <span class="method-tag mono">${escapeHtml(service.method || 'GET')}</span>
          </div>
          <a
            class="service-url mono"
            href="${escapeHtml(service.url)}"
            target="_blank"
            rel="noopener noreferrer"
            title="${escapeHtml(service.url)}"
          >${escapeHtml(formatShortUrl(service.url))}</a>
          ${detailText ? `<p class="service-detail">${escapeHtml(detailText)}</p>` : ''}
        </div>
        <div class="service-metrics">
          <div class="metric-chip">
            <span class="metric-label">Response</span>
            <span class="metric-value mono">${escapeHtml(httpText)}</span>
          </div>
          <div class="metric-chip">
            <span class="metric-label">Latency</span>
            <span class="metric-value mono">${escapeHtml(latencyText)}</span>
          </div>
          <div class="service-status-cell">
            ${renderStatusBadge(service.status)}
          </div>
        </div>
      </div>
      ${renderHistoryStrip(service, history)}
    </article>`;
}

function renderGroupSection(group, history) {
  const servicesHtml = group.services
    .map((service) => renderServiceRow(service, history))
    .join('');
  return `
    <section
      class="card group-section"
      id="group-${escapeHtml(group.id)}"
      aria-labelledby="heading-group-${escapeHtml(group.id)}"
    >
      <header class="group-header">
        <div class="group-title-wrap">
          <h2 id="heading-group-${escapeHtml(group.id)}">
            <a class="anchor-link" href="#group-${escapeHtml(group.id)}">${escapeHtml(group.name)}</a>
          </h2>
          ${group.summary ? `<span class="group-summary">${escapeHtml(group.summary)}</span>` : ''}
        </div>
        ${renderStatusBadge(group.status)}
      </header>
      <div class="service-list">
        ${servicesHtml}
      </div>
    </section>`;
}

function renderOverviewCards(groups) {
  return groups
    .map((group) => {
      const operationalCount = group.services.filter(
        (s) => s.status === 'operational',
      ).length;
      return `
        <a class="overview-card overview-${escapeHtml(group.status)}" href="#group-${escapeHtml(group.id)}">
          <div class="overview-card-top">
            <span class="overview-name">${escapeHtml(group.name)}</span>
            ${renderStatusBadge(group.status)}
          </div>
          <span class="overview-count">${operationalCount} / ${group.services.length} operational</span>
        </a>`;
    })
    .join('');
}

const FAVICON_DATA_URI =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="12" fill="#243533"/><path d="M14 12h15l7 7v17H14zM29 12v8h7M20 26h10M20 31h7" stroke="#c0d5b5" stroke-width="2" fill="none"/></svg>',
  );

export function renderStatusPageHtml(report, options = {}) {
  const repoSlug =
    typeof options.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(options.repo)
      ? options.repo
      : 'kriss-spy/onlystory';
  const repoUrl = `https://github.com/${repoSlug}`;
  const overall = report.overall ?? {
    status: 'down',
    headline: 'Status unavailable',
    counts: { operational: 0, maintenance: 0, degraded: 0, down: 0, total: 0 },
  };
  const counts = overall.counts ?? {
    operational: 0,
    maintenance: 0,
    degraded: 0,
    down: 0,
    total: 0,
  };
  const history = Array.isArray(report.history) ? report.history : [];
  const generatedUtc = formatUtcTimestamp(report.generatedAt);
  const probeLocation = report.probeLocation ?? {
    provider: 'GitHub Actions',
    region: 'US',
    note: 'Checks run from GitHub Actions (US). If a service shows Operational here while failing on your device, the issue is likely your local network, ISP, DNS, proxy, or regional routing.',
  };

  const countParts = [];
  if (counts.operational > 0)
    countParts.push(`${counts.operational} Operational`);
  if (counts.maintenance > 0)
    countParts.push(`${counts.maintenance} Maintenance`);
  if (counts.degraded > 0) countParts.push(`${counts.degraded} Degraded`);
  if (counts.down > 0) countParts.push(`${counts.down} Down`);
  const countsSummary =
    countParts.length > 0 ? countParts.join(' · ') : 'No services checked';

  const groupsHtml = (report.groups ?? [])
    .map((group) => renderGroupSection(group, history))
    .join('');

  return `<!doctype html>
<html lang="en" data-theme="system">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta
      name="description"
      content="Live upstream server status dashboard for Onlystory game downloads and catalog sync (Blue Archive JP/Global, Project SEKAI, Girls' Frontline 1)."
    />
    <title>Onlystory — Upstream Server Status</title>
    <link rel="icon" href="${FAVICON_DATA_URI}" type="image/svg+xml" />
    <script>
      (function () {
        try {
          var saved = localStorage.getItem('onlystory.status.theme');
          var theme =
            saved === 'light' || saved === 'dark' || saved === 'system'
              ? saved
              : 'system';
          document.documentElement.dataset.theme = theme;
          document.documentElement.style.colorScheme =
            theme === 'system' ? 'light dark' : theme;
        } catch (e) {}
      })();
    </script>
    <style>
      :root {
        --bg: #f5f6f9;
        --surface: #ffffff;
        --raised: #ffffff;
        --text: #1b2230;
        --muted: #5a6475;
        --line: #dfe3eb;
        --accent: #4552ad;
        --on-accent: #ffffff;
        --soft: #eceefd;

        --ok-text: #16653c;
        --ok-bg: #e5f5ec;
        --ok-border: #b7e3c9;
        --ok-bar: #22945a;

        --maint-text: #2a479e;
        --maint-bg: #e9eefe;
        --maint-border: #c2cff9;
        --maint-bar: #4562c7;

        --deg-text: #815410;
        --deg-bg: #fbefd9;
        --deg-border: #ecd2a4;
        --deg-bar: #c9881c;

        --down-text: #9a432a;
        --down-bg: #fbe9e4;
        --down-border: #efc4b8;
        --down-bar: #c94d34;

        --bar-empty: #e3e7ef;
        --shadow: 0 1px 2px rgba(17, 24, 39, 0.05);
        font-family: 'DM Sans', 'Segoe UI', system-ui, -apple-system, sans-serif;
        color: var(--text);
        background: var(--bg);
        text-rendering: optimizeLegibility;
      }

      @media (prefers-color-scheme: dark) {
        :root[data-theme='system'] {
          --bg: #14171d;
          --surface: #1c2028;
          --raised: #272d37;
          --text: #edf1f7;
          --muted: #adb6c6;
          --line: #343b49;
          --accent: #b8c5ff;
          --on-accent: #18234e;
          --soft: #303652;

          --ok-text: #7ee0ae;
          --ok-bg: #183024;
          --ok-border: #28563f;
          --ok-bar: #38b878;

          --maint-text: #a5bfff;
          --maint-bg: #1e2842;
          --maint-border: #334778;
          --maint-bar: #6e8ff5;

          --deg-text: #e8bd72;
          --deg-bg: #3b3020;
          --deg-border: #634d2c;
          --deg-bar: #e0a943;

          --down-text: #f3a691;
          --down-bg: #3e221c;
          --down-border: #6b382d;
          --down-bar: #e06c55;

          --bar-empty: #2c3340;
          --shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
        }
      }

      :root[data-theme='dark'] {
        --bg: #14171d;
        --surface: #1c2028;
        --raised: #272d37;
        --text: #edf1f7;
        --muted: #adb6c6;
        --line: #343b49;
        --accent: #b8c5ff;
        --on-accent: #18234e;
        --soft: #303652;

        --ok-text: #7ee0ae;
        --ok-bg: #183024;
        --ok-border: #28563f;
        --ok-bar: #38b878;

        --maint-text: #a5bfff;
        --maint-bg: #1e2842;
        --maint-border: #334778;
        --maint-bar: #6e8ff5;

        --deg-text: #e8bd72;
        --deg-bg: #3b3020;
        --deg-border: #634d2c;
        --deg-bar: #e0a943;

        --down-text: #f3a691;
        --down-bg: #3e221c;
        --down-border: #6b382d;
        --down-bar: #e06c55;

        --bar-empty: #2c3340;
        --shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        line-height: 1.5;
        font-size: 14px;
      }

      a {
        color: var(--accent);
        text-decoration: none;
      }

      a:hover {
        text-decoration: underline;
        text-underline-offset: 3px;
      }

      button {
        font: inherit;
        color: inherit;
      }

      :focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }

      .mono {
        font-family: ui-monospace, 'Cascadia Code', 'SFMono-Regular', Menlo, Consolas, monospace;
        font-variant-numeric: tabular-nums;
      }

      .page {
        max-width: 1040px;
        margin: 0 auto;
        padding: 20px 20px 48px;
        display: flex;
        flex-direction: column;
        gap: 18px;
      }

      .topbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }

      .brand {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        color: var(--text);
      }

      .brand:hover {
        text-decoration: none;
      }

      .brand-mark {
        width: 32px;
        height: 32px;
        border-radius: 8px;
        flex-shrink: 0;
      }

      .brand-title {
        font-size: 17px;
        font-weight: 650;
        letter-spacing: -0.02em;
      }

      .brand-subtitle {
        font-size: 13px;
        color: var(--muted);
        margin-left: 6px;
        font-weight: 500;
      }

      .topbar-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }

      .action-link,
      .action-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 34px;
        padding: 6px 11px;
        border-radius: 6px;
        border: 1px solid var(--line);
        background: var(--surface);
        color: var(--text);
        font-size: 13px;
        cursor: pointer;
        text-decoration: none;
      }

      .action-link:hover,
      .action-btn:hover {
        background: var(--soft);
        text-decoration: none;
      }

      .theme-switcher {
        display: inline-flex;
        align-items: center;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 7px;
        padding: 2px;
        gap: 2px;
      }

      .theme-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-height: 30px;
        padding: 4px 9px;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--muted);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
      }

      .theme-btn:hover {
        color: var(--text);
        background: var(--soft);
      }

      .theme-btn[aria-checked='true'] {
        background: var(--soft);
        color: var(--accent);
        font-weight: 600;
      }

      .card {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 10px;
        box-shadow: var(--shadow);
      }

      .hero {
        padding: 20px 22px;
        display: flex;
        flex-direction: column;
        gap: 14px;
        border-left: 4px solid var(--ok-bar);
      }

      .hero-operational {
        border-left-color: var(--ok-bar);
      }

      .hero-maintenance {
        border-left-color: var(--maint-bar);
      }

      .hero-degraded {
        border-left-color: var(--deg-bar);
      }

      .hero-down {
        border-left-color: var(--down-bar);
      }

      .hero-top {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
      }

      .hero-heading h1 {
        margin: 0 0 4px;
        font-size: 24px;
        line-height: 1.2;
        letter-spacing: -0.02em;
        font-weight: 650;
      }

      .hero-sub {
        margin: 0;
        color: var(--muted);
        font-size: 13px;
      }

      .hero-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px 20px;
        padding-top: 12px;
        border-top: 1px solid var(--line);
        font-size: 13px;
        color: var(--muted);
      }

      .hero-meta strong {
        color: var(--text);
        font-weight: 600;
      }

      .probe-note {
        padding: 13px 16px;
        border-radius: 8px;
        border: 1px solid var(--line);
        background: var(--bg);
        font-size: 13px;
        color: var(--text);
        display: flex;
        align-items: flex-start;
        gap: 10px;
      }

      .probe-note-icon {
        flex-shrink: 0;
        color: var(--accent);
        margin-top: 2px;
      }

      .probe-note p {
        margin: 0;
      }

      .callout {
        padding: 16px 20px;
        border-radius: 10px;
        border: 1px solid var(--maint-border);
        background: var(--maint-bg);
        color: var(--text);
        display: flex;
        flex-direction: column;
        gap: 12px;
      }

      .callout-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }

      .callout-title-row {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        color: var(--maint-text);
      }

      .callout-title-row h2 {
        margin: 0;
        font-size: 15px;
        font-weight: 650;
      }

      .maintenance-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
        gap: 10px 16px;
      }

      .meta-label {
        display: block;
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
        margin-bottom: 2px;
      }

      .callout-footnote {
        margin: 0;
        font-size: 12px;
        color: var(--muted);
      }

      .overview-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
      }

      .overview-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 13px 15px;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 9px;
        color: var(--text);
        text-decoration: none;
        box-shadow: var(--shadow);
        transition: border-color 0.15s ease, background-color 0.15s ease;
      }

      .overview-card:hover {
        border-color: var(--accent);
        background: var(--raised);
        text-decoration: none;
      }

      .overview-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }

      .overview-name {
        font-weight: 600;
        font-size: 13px;
      }

      .overview-count {
        font-size: 12px;
        color: var(--muted);
      }

      .badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 9px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.3;
        white-space: nowrap;
        border: 1px solid transparent;
      }

      .badge-operational {
        color: var(--ok-text);
        background: var(--ok-bg);
        border-color: var(--ok-border);
      }

      .badge-maintenance {
        color: var(--maint-text);
        background: var(--maint-bg);
        border-color: var(--maint-border);
      }

      .badge-degraded {
        color: var(--deg-text);
        background: var(--deg-bg);
        border-color: var(--deg-border);
      }

      .badge-down {
        color: var(--down-text);
        background: var(--down-bg);
        border-color: var(--down-border);
      }

      .group-section {
        overflow: hidden;
      }

      .group-header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 14px 20px;
        border-bottom: 1px solid var(--line);
        background: var(--raised);
      }

      .group-title-wrap {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 8px 12px;
      }

      .group-header h2 {
        margin: 0;
        font-size: 16px;
        font-weight: 650;
      }

      .anchor-link {
        color: var(--text);
      }

      .anchor-link:hover {
        color: var(--accent);
      }

      .group-summary {
        font-size: 12px;
        color: var(--muted);
      }

      .service-list {
        display: flex;
        flex-direction: column;
      }

      .service-row {
        padding: 15px 20px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .service-row + .service-row {
        border-top: 1px solid var(--line);
      }

      .service-main {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px 20px;
      }

      .service-identity {
        min-width: 0;
        flex: 1 1 340px;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }

      .service-title-line {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }

      .service-title-line h3 {
        margin: 0;
        font-size: 14px;
        font-weight: 600;
      }

      .method-tag {
        font-size: 11px;
        color: var(--muted);
        background: var(--bg);
        border: 1px solid var(--line);
        border-radius: 4px;
        padding: 0 5px;
        line-height: 1.5;
      }

      .service-url {
        font-size: 12px;
        color: var(--muted);
        word-break: break-all;
      }

      .service-url:hover {
        color: var(--accent);
      }

      .service-detail {
        margin: 2px 0 0;
        font-size: 12.5px;
        color: var(--muted);
      }

      .service-row[data-status='down'] .service-detail {
        color: var(--down-text);
      }

      .service-row[data-status='degraded'] .service-detail {
        color: var(--deg-text);
      }

      .service-metrics {
        display: flex;
        align-items: center;
        gap: 14px;
        flex-wrap: wrap;
      }

      .metric-chip {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        min-width: 72px;
      }

      .metric-label {
        font-size: 11px;
        color: var(--muted);
      }

      .metric-value {
        font-size: 13px;
        font-weight: 500;
      }

      .service-status-cell {
        min-width: 116px;
        display: flex;
        justify-content: flex-end;
      }

      .service-history {
        display: flex;
        flex-direction: column;
        gap: 5px;
      }

      .history-bars {
        display: flex;
        align-items: stretch;
        gap: 3px;
        height: 20px;
      }

      .history-bar {
        flex: 1 1 0;
        max-width: 14px;
        min-width: 4px;
        border: 0;
        padding: 0;
        border-radius: 3px;
        background: var(--bar-empty);
        cursor: pointer;
        opacity: 0.92;
        transition: transform 0.1s ease, opacity 0.1s ease;
      }

      .history-bar:hover,
      .history-bar:focus-visible,
      .history-bar[data-active='true'] {
        transform: scaleY(1.14);
        opacity: 1;
      }

      .history-operational {
        background: var(--ok-bar);
      }

      .history-maintenance {
        background: var(--maint-bar);
      }

      .history-degraded {
        background: var(--deg-bar);
      }

      .history-down {
        background: var(--down-bar);
      }

      .history-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px 14px;
        font-size: 12px;
        color: var(--muted);
      }

      .history-inspect {
        font-variant-numeric: tabular-nums;
      }

      .footer {
        display: flex;
        flex-direction: column;
        gap: 12px;
        padding-top: 8px;
        color: var(--muted);
        font-size: 12.5px;
      }

      .legend {
        display: flex;
        flex-wrap: wrap;
        gap: 10px 18px;
        align-items: center;
        padding: 12px 16px;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 9px;
      }

      .legend-item {
        display: inline-flex;
        align-items: center;
        gap: 7px;
      }

      .footer-links {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 16px;
      }

      .refresh-feedback {
        font-size: 12px;
        color: var(--muted);
      }

      @media (max-width: 860px) {
        .overview-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      @media (max-width: 560px) {
        .page {
          padding: 14px 12px 36px;
        }
        .overview-grid {
          grid-template-columns: 1fr;
        }
        .hero {
          padding: 16px;
        }
        .group-header,
        .service-row {
          padding-left: 14px;
          padding-right: 14px;
        }
        .service-metrics {
          width: 100%;
          justify-content: space-between;
        }
        .metric-chip {
          align-items: flex-start;
        }
        .service-status-cell {
          min-width: 0;
          margin-left: auto;
        }
      }
    </style>
  </head>
  <body>
    <div class="page">
      <header class="topbar">
        <a class="brand" href="./">
          <img class="brand-mark" src="${FAVICON_DATA_URI}" width="32" height="32" alt="" />
          <span class="brand-title">Onlystory<span class="brand-subtitle">Upstream Status</span></span>
        </a>
        <div class="topbar-actions">
          <div class="theme-switcher" role="radiogroup" aria-label="Color theme">
            <button type="button" class="theme-btn" role="radio" aria-checked="false" data-theme-value="light" title="Use light theme">
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
              <span>Light</span>
            </button>
            <button type="button" class="theme-btn" role="radio" aria-checked="false" data-theme-value="dark" title="Use dark theme">
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M12.6 10.3A5.5 5.5 0 0 1 5.7 3.4a5.5 5.5 0 1 0 6.9 6.9Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
              <span>Dark</span>
            </button>
            <button type="button" class="theme-btn" role="radio" aria-checked="true" data-theme-value="system" title="Follow system theme">
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2" y="2.5" width="12" height="8.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 13.5h5M8 11v2.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
              <span>System</span>
            </button>
          </div>
          <button type="button" class="action-btn" id="refresh-btn" title="Check status.json for a newer snapshot">
            Refresh
          </button>
          <a class="action-link mono" href="./status.json">status.json</a>
          <a class="action-link" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a>
        </div>
      </header>

      <main class="page-main" style="display: flex; flex-direction: column; gap: 18px">
        <section class="card hero hero-${escapeHtml(overall.status)}" aria-labelledby="overall-status-heading">
          <div class="hero-top">
            <div class="hero-heading">
              <h1 id="overall-status-heading">${escapeHtml(overall.headline)}</h1>
              <p class="hero-sub">${escapeHtml(countsSummary)}</p>
            </div>
            ${renderStatusBadge(overall.status)}
          </div>

          <div class="probe-note" role="note">
            <svg class="probe-note-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5" />
              <path d="M8 7v4M8 4.6v.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
            <p>
              <strong>Probe location: ${escapeHtml(probeLocation.provider)} (${escapeHtml(probeLocation.region)}).</strong>
              ${escapeHtml(probeLocation.note)}
            </p>
          </div>

          <div class="hero-meta">
            <span>
              Last checked:
              <strong class="mono" data-local-time="${escapeHtml(report.generatedAt)}">${escapeHtml(generatedUtc)}</strong>
              <span id="relative-age" class="refresh-feedback"></span>
            </span>
            <span>Schedule: <strong>Every 30 minutes</strong></span>
            <span>History retained: <strong>${history.length} / ${report.historyLimit ?? 96} checks</strong></span>
            <span id="refresh-status" class="refresh-feedback" aria-live="polite"></span>
          </div>
        </section>

        ${renderMaintenanceBanner(report.maintenance)}

        <nav class="overview-grid" aria-label="Game services summary">
          ${renderOverviewCards(report.groups ?? [])}
        </nav>

        ${groupsHtml}
      </main>

      <footer class="footer">
        <div class="legend" aria-label="Status definitions">
          <span class="legend-item">${renderStatusBadge('operational')}<span>Healthy response</span></span>
          <span class="legend-item">${renderStatusBadge('maintenance')}<span>Scheduled maintenance</span></span>
          <span class="legend-item">${renderStatusBadge('degraded')}<span>Slow, partial, or fallback</span></span>
          <span class="legend-item">${renderStatusBadge('down')}<span>Unreachable or error</span></span>
        </div>
        <div class="footer-links">
          <span>
            Lightweight HEAD / bounded GET probes only. Machine-readable snapshot at
            <a class="mono" href="./status.json">status.json</a>.
          </span>
          <a href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repoSlug)}</a>
        </div>
      </footer>
    </div>

    <script id="status-data" type="application/json">${safeJsonForScript({
      generatedAt: report.generatedAt,
      historyLimit: report.historyLimit ?? 96,
    })}</script>
    <script>
      (function () {
        var STORAGE_KEY = 'onlystory.status.theme';
        var buttons = Array.prototype.slice.call(
          document.querySelectorAll('[data-theme-value]'),
        );

        function applyTheme(theme, persist) {
          var normalized =
            theme === 'light' || theme === 'dark' || theme === 'system'
              ? theme
              : 'system';
          document.documentElement.dataset.theme = normalized;
          document.documentElement.style.colorScheme =
            normalized === 'system' ? 'light dark' : normalized;
          buttons.forEach(function (btn) {
            var active = btn.getAttribute('data-theme-value') === normalized;
            btn.setAttribute('aria-checked', active ? 'true' : 'false');
          });
          if (persist) {
            try {
              localStorage.setItem(STORAGE_KEY, normalized);
            } catch (e) {}
          }
        }

        var initialTheme = document.documentElement.dataset.theme || 'system';
        applyTheme(initialTheme, false);

        buttons.forEach(function (btn) {
          btn.addEventListener('click', function () {
            applyTheme(btn.getAttribute('data-theme-value'), true);
          });
        });

        function formatLocal(iso) {
          var ms = Date.parse(iso);
          if (!isFinite(ms)) return iso;
          try {
            return new Intl.DateTimeFormat(undefined, {
              year: 'numeric',
              month: 'short',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              timeZoneName: 'short',
            }).format(new Date(ms));
          } catch (e) {
            return new Date(ms).toLocaleString();
          }
        }

        document.querySelectorAll('[data-local-time]').forEach(function (el) {
          var iso = el.getAttribute('data-local-time');
          if (!iso) return;
          el.textContent = formatLocal(iso);
          el.setAttribute('title', iso);
        });

        document
          .querySelectorAll('[data-local-range-start]')
          .forEach(function (el) {
            var start = el.getAttribute('data-local-range-start');
            var end = el.getAttribute('data-local-range-end');
            if (start && end) {
              el.textContent = formatLocal(start) + ' – ' + formatLocal(end);
            }
          });

        function updateRelativeAge(iso) {
          var ageEl = document.getElementById('relative-age');
          if (!ageEl || !iso) return;
          var diffSec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
          if (!isFinite(diffSec)) return;
          if (diffSec < 60) {
            ageEl.textContent = '(just now)';
          } else if (diffSec < 3600) {
            var mins = Math.round(diffSec / 60);
            ageEl.textContent = '(' + mins + ' min ago)';
          } else {
            var hours = Math.round(diffSec / 3600);
            ageEl.textContent = '(' + hours + ' hr ago)';
          }
        }

        var embedded = {};
        try {
          embedded = JSON.parse(
            document.getElementById('status-data').textContent || '{}',
          );
        } catch (e) {}
        updateRelativeAge(embedded.generatedAt);

        document.querySelectorAll('[data-service-history]').forEach(function (box) {
          var inspectEl = box.querySelector('.history-inspect');
          var bars = Array.prototype.slice.call(box.querySelectorAll('.history-bar'));
          if (!inspectEl || bars.length === 0) return;

          function showBar(bar) {
            bars.forEach(function (b) {
              b.removeAttribute('data-active');
            });
            bar.setAttribute('data-active', 'true');
            var when = formatLocal(bar.getAttribute('data-checked-at') || '');
            var st = bar.getAttribute('data-status') || '';
            var http = bar.getAttribute('data-http') || '';
            var lat = bar.getAttribute('data-latency') || '';
            inspectEl.textContent = when + ' · ' + st + ' · ' + http + ' · ' + lat;
          }

          bars.forEach(function (bar) {
            bar.addEventListener('mouseenter', function () {
              showBar(bar);
            });
            bar.addEventListener('focus', function () {
              showBar(bar);
            });
            bar.addEventListener('click', function () {
              showBar(bar);
            });
          });
        });

        var refreshBtn = document.getElementById('refresh-btn');
        var refreshStatus = document.getElementById('refresh-status');
        if (refreshBtn && refreshStatus) {
          refreshBtn.addEventListener('click', function () {
            refreshBtn.disabled = true;
            refreshStatus.textContent = 'Checking for newer snapshot…';
            fetch('./status.json?t=' + Date.now(), { cache: 'no-store' })
              .then(function (res) {
                if (!res.ok) throw new Error('HTTP ' + res.status);
                return res.json();
              })
              .then(function (data) {
                if (data && data.generatedAt && data.generatedAt !== embedded.generatedAt) {
                  window.location.reload();
                  return;
                }
                updateRelativeAge(embedded.generatedAt);
                refreshStatus.textContent = 'Up to date with latest check.';
              })
              .catch(function () {
                refreshStatus.textContent = 'Could not fetch status.json.';
              })
              .finally(function () {
                refreshBtn.disabled = false;
              });
          });
        }
      })();
    </script>
  </body>
</html>
`;
}
