// Employer/job identifiers survive locale changes, alternate slugs and tracking links.
export type Board = { kind: 'workday' | 'oracle' | 'icims'; tenant: string; site: string; name: string };
export function parseBoard(link: string): Board | undefined {
  try {
    const u = new URL(link);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return;
    const path = u.pathname.replace(/^\/[a-z]{2}-[a-z]{2}\//i, '/');
    if (/internal|referral/i.test(path.split('/job/')[0])) return;
    const wd = u.hostname.match(/^([a-z0-9-]+\.wd\d+)\.myworkdayjobs\.com$/);
    const site = path.match(/^\/([\w-]+)\/job\/.+/i);
    if (wd && site) return { kind: 'workday', tenant: wd[1], site: site[1], name: wd[1].split('.')[0] };
    const alt = u.hostname.match(/^(wd\d+)\.myworkdaysite\.com$/);
    const parts = path.match(/^\/recruiting\/([a-z0-9-]+)\/([\w-]+)\/job\/.+/i);
    if (alt && parts)
      return { kind: 'workday', tenant: parts[1] + '.' + alt[1], site: parts[2], name: parts[1] };
    const oracle = u.hostname.match(/^([a-z0-9-]+\.fa(?:\.[a-z0-9-]+){0,3})\.oraclecloud\.com$/);
    const cx = path.match(/^\/hcmUI\/CandidateExperience\/[\w-]+\/sites\/([\w-]+)\/job\/[\w-]+/i);
    if (oracle && cx) return { kind: 'oracle', tenant: oracle[1], site: cx[1], name: u.hostname };
    const icims = u.hostname.match(/^([a-z0-9-]+)\.icims\.com$/);
    if (icims && /^\/jobs\/\d+\//.test(path))
      return { kind: 'icims', tenant: icims[1], site: 'jobs', name: icims[1] };
  } catch {
    return;
  }
}
export function jobKey(link: string) {
  try {
    const u = new URL(link);
    const board = parseBoard(link);
    if (board) {
      const id =
        board.kind === 'workday'
          ? u.pathname
              .replace(/\/apply\/?$/i, '')
              .replace(/\/$/, '')
              .match(/_([^/]+)$/)?.[1]
          : u.pathname.match(/\/jobs?\/([\w-]+)/i)?.[1];
      if (id) return [board.kind, board.tenant.split('.')[0], id].join(':').toLowerCase();
    }
    for (const key of [...u.searchParams.keys()])
      if (/^(utm_|source$|ref$|tracking|gclid$)/i.test(key)) u.searchParams.delete(key);
    return (u.host + u.pathname.replace(/\/$/, '') + u.search).toLowerCase();
  } catch {
    return link.toLowerCase();
  }
}
export function novelJobs<T extends { applyUrl: string }>(old: { applyUrl: string }[], incoming: T[]) {
  const seen = new Set(old.map((j) => jobKey(j.applyUrl)));
  return incoming.filter((j) => {
    const key = jobKey(j.applyUrl);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function booleanQuery(domain: string, query: string, location: string) {
  const clean = (s: string) => s.replace(/["\n]/g, ' ').trim();
  const where = /^(uk|united kingdom|gb|gbr)$/i.test(location)
    ? '("United Kingdom" OR "UK" OR "London")'
    : '"' + clean(location) + '" ("UK" OR "United Kingdom")';
  return 'site:' + domain + ' "' + clean(query) + '" ' + where;
}
