// December 2026 FTSE 100 additions. Only employer-hosted listings and enterprise ATS tenants.
import { createHash } from 'node:crypto';
import type { ServerJobResult } from './server.js';

import { workday, oracle, careers, type Format } from './src/data/ftseSources.js';

type Row = { title: string; url: string; place: string; date?: string; snippet?: string };
type Task = { company: string; ats: string; tier: 'top_uk'; run: () => Promise<ServerJobResult[]> };
type Helpers = {
  matchesKeyword: (title: string, extra: string, query: string) => boolean;
  isUkLocationText: (value: string) => boolean;
  stripHtml: (html: string) => string;
  normalizeDateToIso: (date?: string) => string | undefined;
  userAgent: string;
};

const cache = new Map<string, { until: number; text: string }>();
const isGB = /^(GB|GBR|UK|United Kingdom|Great Britain)$/i;
const country = /\b(united kingdom|uk|gb|gbr|england|scotland|wales|northern ireland)\b/i;
const readable = (s: string) => {
  try {
    s = decodeURIComponent(s);
  } catch {
    /* retain malformed slugs */
  }
  return s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
};

export function extraTasks(
  query: string,
  location: string,
  refresh: boolean,
  h: Helpers,
  signal: AbortSignal,
  discovery?: { workday: string[][]; oracle: string[][]; icims: string[][] },
) {
  const tasks: Task[] = [];
  const allUK = isGB.test(location) || location.toLowerCase() === 'remote';
  const matches = (title: string, extra = '') => h.matchesKeyword(title, extra, query);
  const local = (place: string) =>
    allUK || place.toLowerCase().includes(location.toLowerCase()) || /\bremote\b/i.test(place);
  const uk = (place: string) =>
    !/\b(new york|new england|new south wales|united states|australia|canada|ontario)\b/i.test(place) &&
    (country.test(place) ||
      (discovery &&
        /\b(derry|londonderry|haywards heath|weybridge|basingstoke|chelmsford|maidstone|maidenhead|watford|peterborough|guildford|swindon|warwick|peterlee|newport|preston|chester|hounslow|high wycombe|dundee|durham|stevenage|brighton|luton|croydon|cambridgeshire|tyne and wear|yorkshire|greater london)\b/i.test(
          place,
        )) ||
      h.isUkLocationText(place) ||
      /\b(bury|derby|coventry|leicester|chester|warwick|bradford|exeter|luton|swansea|guildford|norwich|dundee|peterlee|hatfield|uxbridge|sidcup|wakefield|east kilbride|morpeth|heathrow|kingston upon thames|bebington|burton on trent|weybridge|torness|amersham|cheltenham|crawley|woking|bath|brighton|harlow|durham|guildford|windsor)\b/i.test(
        place,
      ));

  async function read(url: string, body?: object, reuse = false) {
    const old = cache.get(url);
    if (reuse && !refresh && old && old.until > Date.now()) return old.text;
    const res = await fetch(url, {
      headers: {
        'User-Agent': h.userAgent,
        ...(body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : {}),
      },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      ...(discovery ? { redirect: 'error' as const } : {}),
      signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    if (!text.trim() || /<title>\s*(just a moment|access denied)/i.test(text))
      throw new Error('No listings response');
    if (reuse && text.length < 1500000) {
      if (cache.size >= 80) cache.delete(cache.keys().next().value!);
      cache.set(url, { text, until: Date.now() + 600000 });
    }
    return text;
  }

  function asJobs(
    rows: Row[],
    company: string,
    ats: string,
    method: ServerJobResult['fetchMethod'],
  ): ServerJobResult[] {
    return rows
      .filter((r) => r.title && local(r.place) && /^https:\/\//.test(r.url))
      .map((r) => ({
        id: 'ftse-' + createHash('sha256').update(r.url).digest('hex').slice(0, 20),
        title: r.title,
        company,
        tier: 'top_uk',
        location: r.place,
        ats,
        applyUrl: r.url,
        postedDate: r.date || 'Live',
        postedDateIso: h.normalizeDateToIso(r.date),
        snippet: r.snippet?.slice(0, 320) || 'Employer listing on ' + new URL(r.url).hostname,
        fetchMethod: method,
      }));
  }
  function add(
    company: string,
    ats: string,
    method: ServerJobResult['fetchMethod'],
    load: () => Promise<Row[]>,
  ) {
    tasks.push({ company, ats, tier: 'top_uk', run: async () => asJobs(await load(), company, ats, method) });
  }

  for (const [company, cluster, site] of discovery?.workday ?? workday)
    add(company, 'workday', 'direct_json', async () => {
      const tenant = cluster.split('.')[0];
      const host = 'https://' + cluster + '.myworkdayjobs.com';
      const base =
        tenant === 'southernwater'
          ? 'https://wd3.myworkdaysite.com/en-US/recruiting/southernwater'
          : tenant === 'riotinto'
            ? 'https://wd3.myworkdaysite.com/en-US/recruiting/riotinto'
            : host + '/en-US';
      const rows: Row[] = [];
      // Workday accepts at most 20 per page. Use the UK country facet where the tenant offers it.
      let searchText = query;
      const appliedFacets: Record<string, string[]> = {};
      for (let offset = 0; offset < 80; offset += 20) {
        try {
          const data = JSON.parse(
            await read(host + '/wday/cxs/' + tenant + '/' + site + '/jobs', {
              appliedFacets,
              limit: 20,
              offset,
              searchText,
            }),
          );
          if (
            discovery &&
            offset === 0 &&
            !data.jobPostings?.length &&
            !Object.keys(appliedFacets).length &&
            /\s/.test(query)
          ) {
            // Retry the most specific token on employers with exact phrase search.
            const keyword = query
              .split(/\s+/)
              .filter((t) => !/^(senior|junior|lead|graduate|the|and)$/i.test(t))
              .sort((a, b) => b.length - a.length)[0];
            if (keyword && keyword !== query) {
              const retry = JSON.parse(
                await read(host + '/wday/cxs/' + tenant + '/' + site + '/jobs', {
                  appliedFacets,
                  limit: 20,
                  offset: 0,
                  searchText: keyword,
                }),
              );
              Object.assign(data, retry);
              searchText = keyword;
            }
          }
          if (!Array.isArray(data.jobPostings)) throw new Error('Missing Workday listings');
          for (const item of data.jobPostings) {
            if (!item.title || !item.externalPath?.startsWith('/job/')) continue;
            if (
              discovery &&
              (item.externalPath.includes('..') ||
                item.canApply === false ||
                Date.parse(item.endDate) < Date.now() - 86400000)
            )
              continue;
            if (
              discovery &&
              searchText !== query &&
              !query
                .toLowerCase()
                .split(/\s+/)
                .every((t) => item.title.toLowerCase().includes(t))
            )
              continue;
            const city = readable(item.externalPath.split('/')[2] || '');
            const place = item.locationsText || city;
            if (!uk(place + ' ' + city) && !appliedFacets.locationCountry) continue;
            if (appliedFacets.locationCountry && !uk(place + ' ' + city) && !allUK) continue;
            rows.push({
              title: item.title,
              place: !uk(place + ' ' + city)
                ? 'United Kingdom'
                : /^\d+ locations/i.test(place)
                  ? city
                  : place,
              url: base + '/' + site + item.externalPath,
              date: item.postedOn,
            });
          }
          if (offset === 0 && data.total > 20) {
            const facet = data.facets?.find((f: any) => f.facetParameter === 'locationCountry');
            const gb = facet?.values?.find((v: any) => v.descriptor === 'United Kingdom');
            if (gb?.id && gb.count < data.total) {
              appliedFacets.locationCountry = [gb.id];
              offset = -20;
              continue;
            }
          }
          if (data.jobPostings.length < 20 || data.total <= offset + 20) break;
        } catch (error) {
          if (!rows.length) throw error;
          break;
        }
      }
      return rows;
    });

  for (const [company, prefix, site] of discovery?.oracle ?? oracle)
    add(company, 'oracle', 'direct_json', async () => {
      const host = 'https://' + prefix + '.oraclecloud.com';
      const rows: Row[] = [];
      for (let offset = 0; offset < 100; offset += 25) {
        const finder =
          'findReqs;siteNumber=' +
          site +
          ',limit=25,offset=' +
          offset +
          ',keyword=' +
          encodeURIComponent(query.replace(/[,;]/g, ' '));
        try {
          const page = JSON.parse(
            await read(
              host +
                '/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=' +
                finder,
            ),
          ).items?.[0];
          if (!page) throw new Error('Missing Oracle page');
          for (const r of page.requisitionList ?? []) {
            if (
              discovery &&
              (r.IsExpired === true || Date.parse(r.ExternalPostedEndDate || r.PostingEndDate) < Date.now())
            )
              continue;
            const locations = [
              [r.PrimaryLocation, r.PrimaryLocationCountry],
              ...(r.secondaryLocations ?? []).map((s: any) => [s.Name || s.LocationName, s.CountryCode]),
            ];
            const pick = locations.find(
              ([name, code]) => name && (code ? isGB.test(code) : uk(name)) && local(name),
            );
            if (!pick || !r.Title || !r.Id) continue;
            rows.push({
              title: r.Title,
              place: pick[0],
              date: r.PostedDate?.slice(0, 10),
              url: host + '/hcmUI/CandidateExperience/en/sites/' + site + '/job/' + r.Id,
              snippet: h.stripHtml(r.ShortDescriptionStr || r.Department || ''),
            });
          }
          if (!page.requisitionList?.length || offset + 25 >= page.TotalJobsCount) break;
        } catch (error) {
          if (!rows.length) throw error;
          break;
        }
      }
      return rows;
    });
  if (discovery) {
    for (const [company, tenant] of discovery.icims)
      add(company, 'icims', 'ssr_html', async () => {
        const host = 'https://' + tenant + '.icims.com';
        const unique = new Map<string, Row>();
        for (let page = 1; page <= 3; page++) {
          try {
            const params = new URLSearchParams({
              ss: '1',
              searchKeyword: query,
              in_iframe: '1',
              pr: String(page - 1),
            });
            const html = await read(host + '/jobs/search?' + params);
            if (!/iCIMS_JobsTable|iCIMS_JobTitle|No jobs found/i.test(html))
              throw new Error('Unreadable career page');
            const before = unique.size;
            for (const card of html.split(/<div[^>]+class="[^"]*iCIMS_JobsTable_Job\b/i).slice(1)) {
              const path = card.match(
                /href=["'](?:https:\/\/[a-z0-9-]+\.icims\.com)?(\/jobs\/\d+\/[^"'?]+?\/job)\b/i,
              )?.[1];
              const place = card.match(/\b(?:UK|GB|United Kingdom)[-, ]+[^<\n]{2,90}/i)?.[0];
              if (!path || !place || path.includes('..')) continue;
              const title = readable(path.split('/')[3]);
              if (matches(title)) unique.set(path, { url: host + path, title, place: readable(place) });
            }
            if (before === unique.size || !/next page|>next</i.test(html)) break;
          } catch (error) {
            if (!unique.size) throw error;
            break;
          }
        }
        return [...unique.values()];
      });
    return tasks;
  }
  async function eightfold(host: string, domain: string, pcsx: boolean) {
    const params = new URLSearchParams({
      domain,
      location: allUK ? 'United Kingdom' : location + ', United Kingdom',
      query,
      num: '20',
      start: '0',
    });
    const data = JSON.parse(
      await read('https://' + host + (pcsx ? '/api/pcsx/search?' : '/api/apply/v2/jobs?') + params),
    );
    const positions = pcsx ? data.data?.positions : data.positions;
    if (!Array.isArray(positions)) throw new Error('Missing Eightfold results');
    const rows: Row[] = [];
    for (const job of positions) {
      const place = [...(job.locations || []), job.location].find((p) => p && uk(p) && local(p));
      if (!place || !job.name || !job.id) continue;
      const url = new URL(
        job.positionUrl || job.canonicalPositionUrl || '/careers/job/' + job.id,
        'https://' + host,
      );
      if (url.hostname !== host) continue;
      const timestamp = job.postedTs || job.t_create;
      rows.push({
        title: job.name,
        place,
        url: url.href,
        snippet: typeof job.department === 'string' ? job.department : undefined,
        date: timestamp ? new Date(timestamp * 1000).toISOString().slice(0, 10) : undefined,
      });
    }
    return rows;
  }
  add('HSBC', 'successfactors', 'rest_v2', () => eightfold('portal.careers.hsbc.com', 'hsbc.com', false));

  async function detail(url: string): Promise<Row | undefined> {
    const html = await read(url, undefined, true);
    if (url.includes('jobs.barrattcareers.co.uk/') || url.includes('careers.abagri.com/')) {
      const match = html.match(/property="og:title" content="([^"]+) in ([^"|]+) \|/i);
      if (match && (url.includes('barrattcareers') || uk(match[2]))) {
        return { title: h.stripHtml(match[1]), place: match[2] + ', United Kingdom', url };
      }
    }
    for (const block of html.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (!block[1].includes('JobPosting')) continue;
      // Some employer descriptions contain unescaped newlines.
      const raw = block[1].replace(/[\r\n\t]/g, ' ');
      const posting = JSON.parse(raw);
      const job = [posting]
        .flat()
        .flatMap((p) => p['@graph'] ?? [p])
        .find((p) => p['@type'] === 'JobPosting');
      if (!job?.title) continue;
      if (job.validThrough && Date.parse(job.validThrough) < Date.now() - 86400000) return;
      const address = [job.jobLocation]
        .flat()
        .map((p) => p?.address)
        .find(
          (a) => a && isGB.test(a.addressCountry?.name || a.addressCountry) && local(a.addressLocality || ''),
        );
      if (!address) return;
      return {
        title: job.title,
        place: [address.addressLocality, 'United Kingdom'].filter(Boolean).join(', '),
        url,
        date: job.datePosted?.slice(0, 10),
        snippet: h.stripHtml(job.description || ''),
      };
    }
    throw new Error('Missing job metadata');
  }

  async function sitemap(base: string, format: Format) {
    const xml = await read(base, undefined, true);
    const rows: Row[] = [];
    const candidates: string[] = [];
    const links = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)];
    if (!links.length) throw new Error('Missing sitemap');
    for (const [, href] of links) {
      let url: URL;
      try {
        url = new URL(href.replace(/&amp;/g, '&'));
      } catch {
        continue;
      }
      if (url.hostname === 'abagriweb.itssystems.co.uk' && base.includes('careers.abagri.com'))
        url.hostname = 'careers.abagri.com';
      if (url.origin !== new URL(base).origin || url.username || url.password) continue;
      const path = url.pathname;
      if (format === 'ukBrand' && !/^\/(certasenergy|flogasbritain)\/job\//.test(path)) continue;
      const city = path.match(/^\/(?:en\/)?job\/([^/]+)\/([^/]+)\//);
      let slug =
        (format === 'city' ? city?.[2] : undefined) ||
        path.match(/\/gb\/en\/job\/[^/]+\/([^/]+)/i)?.[1] ||
        path.match(/\/global\/gb\/job\/[^/]+\/([^/]+)/)?.[1] ||
        path.match(/\/offer\/([^/]+)\//)?.[1] ||
        path.match(/\/(?:uk\/jobs|vacancies)\/\d+\/([^/]+)/)?.[1] ||
        path.match(/^\/(?:[a-z]+\/)?jobs?\/([^/]+)/i)?.[1];
      if (!slug || /^(search|new|page|categories|locations)$/i.test(slug)) continue;
      slug = slug.replace(/\.html$|-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$|^\d+-|-\d{7,}$/gi, '');
      let title = readable(slug);
      if (!matches(title)) continue;
      if (format === 'detail') {
        candidates.push(url.href);
        continue;
      }
      let place = 'United Kingdom';
      if (format === 'city') {
        if (!city || !uk(readable(city[1]))) continue;
        place = readable(city[1]) + ', United Kingdom';
      } else if (format === 'admiral') {
        const parts = title.split(/ in /i);
        if (parts.length > 1) {
          place = parts.pop() + ', United Kingdom';
          title = parts.join(' in ');
        }
        title = title.replace(/ jid \d+$/i, '');
        place = place.replace(/ jid \d+/i, '');
      } else {
        if (format === 'global' && !/\b(united kingdom|scotland|torness|egl1 newcastle)\b/i.test(title))
          continue;
        if (!allUK && !local(title)) {
          if (path.includes('/offer/')) candidates.push(url.href);
          continue;
        }
        if (!allUK && title.toLowerCase().includes(location.toLowerCase()))
          place = location + ', United Kingdom';
        title = title.replace(/ united kingdom.*$/i, '').replace(/ [a-z]{1,2}\d[a-z\d]? \d[a-z]{2}$/i, '');
      }
      if (title) rows.push({ title, place, url: url.href });
    }
    // Limit detail requests to matching slugs and keep successful siblings if a page disappears.
    let failures = 0;
    const selected = [...new Set(candidates)]
      .sort(
        (a, b) =>
          Number(readable(b).toLowerCase().includes(query.toLowerCase())) -
          Number(readable(a).toLowerCase().includes(query.toLowerCase())),
      )
      .slice(0, 12);
    for (let i = 0; i < selected.length && !signal.aborted; i += 2) {
      const batch = await Promise.allSettled(selected.slice(i, i + 2).map(detail));
      for (const item of batch) {
        if (item.status === 'rejected') failures++;
        else if (item.value) rows.push(item.value);
      }
    }
    if (!rows.length && selected.length && failures === selected.length)
      throw new Error('Job pages unavailable');
    return rows;
  }

  async function listings(company: string, base: string) {
    const pages = [base];
    if (company === 'NatWest Group') pages.unshift(base + '?keywords=' + encodeURIComponent(query));
    if (/\/v2\/job\/search$/.test(base)) {
      pages.unshift(base + '?keywords=' + encodeURIComponent(query));
      pages.push(base + '?page=2', base + '?page=3');
    }
    const rows: Row[] = [];
    let recognised = false;
    for (const page of pages) {
      let html: string;
      try {
        html = await read(page, undefined, !page.includes('keywords='));
      } catch (error) {
        if (pages.length === 1) throw error;
        continue;
      }
      if (company === 'Balfour Beatty') {
        const raw = html.match(/data-initial-data="([^"]+)"/)?.[1];
        if (!raw) throw new Error('Missing search data');
        const data = JSON.parse(raw.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
        for (const r of data.items) {
          if (r.id && r.jobTitle && matches(r.jobTitle) && uk(r.region + ' ' + r.location))
            rows.push({
              title: r.jobTitle,
              place: r.location + ', ' + r.region,
              url: base + 'details/' + r.id + '/',
            });
        }
        return rows;
      }
      if (company === 'British Land') {
        for (const card of html.split('class="jobs__card"').slice(1)) {
          const title = h.stripHtml(card.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)?.[1] || '');
          const url = card.match(
            /href=["']?(https:\/\/career012\.successfactors\.eu\/career\?[^"'\s]+)/,
          )?.[1];
          const place = card.match(/--location">[\s\S]*?jobs__card-content">([^<]+)/)?.[1];
          if (!url || !title || !place) continue;
          recognised = true;
          if (matches(title)) rows.push({ title, place, url: url.replace(/&amp;/g, '&') });
        }
        continue;
      }
      for (const m of html.matchAll(/<a\s[^>]*?\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        let u: URL;
        try {
          u = new URL(m[1].replace(/&amp;/g, '&'), base);
        } catch {
          continue;
        }
        if (u.protocol !== 'https:' || u.username || u.password) continue;
        if (
          u.origin !== new URL(base).origin &&
          !(company === 'Ithaca Energy' && u.hostname === 'ithacaenergyuklimited.peoplehr.net')
        )
          continue;
        const path = u.pathname;
        if (
          !/\/job\/detail\.php\?record=\d+|\/opening\.aspx\?v=|\/job-opportunities\/[^/?]+|\/jobs\/fk\w+|\/ProjectDetail\/[^/]+\/\d+|\/jobs\/\d+[\/-]|\/job\/\d+\/|\/jobs\/vacancy\/[^/]+\/\d+|\/search-and-apply\/(?!jobs-by-)[\w-]+\/?$/i.test(
            path + u.search,
          )
        )
          continue;
        const title = h.stripHtml(m[2].match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i)?.[1] || m[2]);
        if (!title) continue;
        recognised = true;
        if (!matches(title)) continue;
        const tail = html.slice(m.index! + m[0].length, m.index! + m[0].length + 1000).split(/<a\s/i)[0];
        const context = h.stripHtml(m[2] + ' ' + tail);
        let place = 'United Kingdom';
        if (path.endsWith('/detail.php')) {
          const city = tail.match(/fa-map-marker-alt[^>]*><\/i>\s*([^<]+)/)?.[1].trim();
          if (!city || /dublin|republic of ireland/i.test(city)) continue;
          place = city + ', United Kingdom';
        } else if (company === 'Games Workshop') {
          if (!/\bUK\b/i.test(context)) continue;
          place = h.stripHtml(tail).split('Closes')[0].trim() || place;
        } else if (company === 'NatWest Group' && allUK) {
          place = 'United Kingdom';
        } else if (company !== 'Ithaca Energy') {
          const info = readable(context + ' ' + path);
          if (!uk(info) || !local(info)) continue;
          if (!allUK) place = location + ', United Kingdom';
        }
        rows.push({ title: title.split(/\s+UK\s+/)[0], place, url: u.href });
      }
    }
    if (!recognised) throw new Error('No readable vacancy cards');
    return rows;
  }

  for (const [company, path, format, ats = 'playwright'] of careers) {
    const url = 'https://' + path;
    add(company, ats, format === 'html' ? 'ssr_html' : 'xml_sitemap', () =>
      format === 'html' ? listings(company, url) : sitemap(url, format),
    );
  }
  // Alternate employer sites only run if the Workday tenant fails or returns no UK jobs.
  const alternatives: Record<string, () => Promise<Row[]>> = {
    Unilever: () => sitemap('https://careers.unilever.com/sitemap.xml', 'city'),
    GSK: async () => {
      const pages = await Promise.allSettled(
        [1, 2].map((n) => sitemap('https://jobs.gsk.com/gb/en/sitemap' + n + '.xml', 'detail')),
      );
      if (pages.every((p) => p.status === 'rejected')) throw new Error('GSK pages unavailable');
      return pages.flatMap((p) => (p.status === 'fulfilled' ? p.value : []));
    },
    Convatec: () => sitemap('https://careers.convatec.com/sitemap.xml', 'detail'),
    Haleon: () => eightfold('careers.haleon.com', 'haleon.com', true),
  };
  for (const task of tasks) {
    const fallback = alternatives[task.company];
    if (!fallback) continue;
    const primary = task.run;
    task.run = async () => {
      const jobs = await primary().catch(() => []);
      if (jobs.length) return jobs;
      signal.throwIfAborted();
      return asJobs(
        await fallback(),
        task.company,
        task.ats,
        task.company === 'Haleon' ? 'direct_json' : 'xml_sitemap',
      );
    };
  }
  return tasks;
}
