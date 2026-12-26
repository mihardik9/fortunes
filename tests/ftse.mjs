// Run with node --import tsx --test tests/ftse.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INITIAL_SOURCES } from '../src/data/seedSources.ts';
process.env.VERCEL = '1';
const { default: app } = await import('../server.ts');
const route = app._router.stack.find((r) => r.route?.path === '/api/search-jobs').route.stack[0].handle;

async function search(options, stub) {
  const previous = globalThis.fetch;
  globalThis.fetch = stub;
  let result;
  try {
    await route(
      { body: { query: 'Engineer', location: 'United Kingdom', forceRefresh: true, ...options } },
      {
        json(value) {
          result = value;
        },
      },
    );
    return result;
  } finally {
    globalThis.fetch = previous;
  }
}

const unavailable = () => Promise.reject(new Error('test unavailable'));
const additions = INITIAL_SOURCES.filter((s) => s.id.startsWith('ftse-'));
test('registry agrees with live tasks, no new open boards, original feeds survive outages', async () => {
  const result = await search({}, (url) =>
    url.startsWith('https://www.amazon.jobs/')
      ? Response.json({ jobs: [{ title: 'Engineer', job_path: '/jobs/123' }] })
      : unavailable(),
  );
  const names = result.sourceBreakdown.map((s) => s.company);
  assert.equal(new Set(additions.map((s) => s.id)).size, additions.length);
  for (const s of additions) {
    assert.ok(names.includes(s.company), s.company);
    assert.doesNotMatch(s.endpointHost, /greenhouse|lever\.co|workable|smartrecruiters|ashbyhq/);
  }
  assert.equal(names.length - additions.length, 86);
  assert.deepEqual(
    result.jobs.map((j) => j.applyUrl),
    ['https://www.amazon.jobs/jobs/123'],
  );
  assert.equal(result.directCount, 1);
});
test('Workday paginates, skips US jobs, deduplicates URLs and keeps other tenants isolated', async () => {
  const result = await search({ atsFilter: 'workday' }, (url, init) => {
    if (!url.includes('lbg.wd3.')) return unavailable();
    const { offset } = JSON.parse(init.body);
    const job = { externalPath: '/job/London/Engineer_123', locationsText: 'London', title: 'Engineer' };
    const foreign = {
      ...job,
      externalPath: '/job/New-York/Engineer_124',
      locationsText: 'New York, United States',
    };
    return Response.json({
      total: 21,
      jobPostings: offset
        ? [{ ...job, externalPath: '/job/Leeds/Engineer_125', locationsText: 'Leeds' }]
        : [foreign, ...Array(19).fill(job)],
    });
  });
  assert.deepEqual(
    result.jobs.map((j) => j.location),
    ['London', 'Leeds'],
  );
  assert.ok(result.jobs.every((j) => j.applyUrl.includes('LBG_Careers/job/')));
});
test('Oracle searches roles, preserves UK jobs from earlier pages and respects city', async () => {
  const result = await search({ atsFilter: 'oracle', location: 'London' }, (url) => {
    if (!url.includes('ekeq.') || !url.includes('keyword=Engineer') || !url.includes('offset=0'))
      return unavailable();
    return Response.json({
      items: [
        {
          TotalJobsCount: 50,
          requisitionList: ['London', 'Leeds'].map((PrimaryLocation, i) => ({
            Id: i + 1,
            Title: 'Engineer',
            PrimaryLocation,
            PrimaryLocationCountry: 'GB',
          })),
        },
      ],
    });
  });
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].location, 'London');
});
test('sitemaps only accept employer links, and HSBC includes a UK secondary location', async () => {
  const result = await search({ atsFilter: 'successfactors' }, (url) => {
    if (url.includes('portal.careers.hsbc.com'))
      return Response.json({
        positions: [{ id: 12, name: 'Engineer', locations: ['Hong Kong', 'London, England, GB'] }],
      });
    if (url.includes('jobs.nationalgrid.com'))
      return new Response(
        '<loc>https://jobs.nationalgrid.com/uk/jobs/17/site-engineer/</loc><loc>https://other.invalid/uk/jobs/18/site-engineer/</loc>',
      );
    return unavailable();
  });
  assert.deepEqual(result.jobs.map((j) => j.company).sort(), ['HSBC', 'National Grid']);
});
test('Fortune-only searches do not trigger the additional UK feeds', async () => {
  const result = await search({ tierFilter: 'fortune500', atsFilter: 'oracle' }, unavailable);
  assert.ok(result.sourceBreakdown.every((s) => s.tier === 'fortune500'));
});
