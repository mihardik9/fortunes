import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseBoard, jobKey, novelJobs, booleanQuery } from '../src/discovery.ts';
import { boards } from '../discoveryBoards.ts';
process.env.VERCEL = '1';
const { default: app } = await import('../server.ts');
const route = app._router.stack.find((r) => r.route?.path === '/api/discover-jobs').route.stack[0].handle;
async function discover(options, stub) {
  const before = global.fetch;
  let result;
  try {
    global.fetch = stub;
    await route(
      { body: { query: 'Data Analyst', location: 'United Kingdom', ...options } },
      {
        json(value) {
          result = value;
        },
      },
    );
    return result;
  } finally {
    global.fetch = before;
  }
}
const wd = 'https://invisors.wd503.myworkdayjobs.com/External/job/Derry/Workday-Data-Analyst--UK-_JR100320';
const ora =
  'https://fa-evxn-saasfaukgovprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/5884';
test('original jobs survive across locales, aliases, reposts and multiple job IDs', () => {
  const base = Object.freeze([{ applyUrl: wd }, { applyUrl: ora }, { applyUrl: ora }]);
  const other = { applyUrl: wd.replace('JR100320', 'JR100321') };
  const incoming = [
    { applyUrl: wd.replace('/External', '/en-US/External') + '/apply?utm_source=test' },
    { applyUrl: ora.replace('CX_1', 'CX_1001') },
    other,
    other,
  ];
  assert.deepEqual(novelJobs(base, incoming), [other]);
  assert.equal(base.length, 3);
  assert.notEqual(jobKey(wd), jobKey(wd.replace('invisors', 'other')));
});
test('only public enterprise portal patterns can become additional sources', () => {
  assert.equal(parseBoard(wd).tenant, 'invisors.wd503');
  assert.equal(parseBoard(ora).site, 'CX_1');
  assert.match(
    booleanQuery('oraclecloud.com', 'Data Analyst', 'United Kingdom'),
    /site:oraclecloud.com "Data Analyst"/,
  );
  for (const bad of [
    wd.replace('https:', 'http:'),
    wd.replace('.com/', '.com.attacker.example/'),
    wd.replace('/External/', '/internal/'),
    wd.replace('.com/', '.com:8443/'),
    'https://example.org/',
    'https://boards.greenhouse.io/example/jobs/1',
    'http://localhost:3000/',
  ])
    assert.equal(parseBoard(bad), undefined);
});
test('additional Workday pagination and local UK jobs survive a failed tenant and a repeated page', async () => {
  let pages = 0;
  const result = await discover({ atsFilter: 'workday' }, (url, opts) => {
    if (!url.includes('invisors.')) throw Error('limited');
    pages++;
    const offset = JSON.parse(opts.body).offset;
    const job = {
      title: 'Data Analyst',
      locationsText: 'Derry',
      externalPath: '/job/Derry/Data-Analyst_JR100320',
    };
    return Response.json({
      total: 21,
      jobPostings: offset
        ? [{ ...job, externalPath: '/job/Derry/Analyst_JR77' }]
        : [
            ...Array(17).fill(job),
            { ...job, externalPath: '/job/Derry/Expired_R1', endDate: '2020-01-01' },
            { ...job, externalPath: '/job/New-York/Analyst_R2', locationsText: 'New York, United States' },
            { ...job, externalPath: '/job/Derry/Analyst_R3', canApply: false },
          ],
    });
  });
  assert.equal(pages, 2);
  assert.equal(result.jobs.length, 2);
  assert.equal(result.sourceBreakdown.filter((r) => !r.ok).length, boards.workday.length - 1);
});
test('a new Oracle tenant uses the public search endpoint, drops closed roles and matches secondary UK locations', async () => {
  const link = ora.replace('fa-evxn-saasfaukgovprod1', 'example');
  const result = await discover(
    { atsFilter: 'oracle', links: [link, link + '?ref=x', wd, 'https://evil.test/'] },
    (url) => {
      if (!url.includes('example.fa.ocs.oraclecloud.com/')) throw Error();
      const job = {
        Id: 111,
        Title: 'Data Analyst',
        PrimaryLocation: 'Paris',
        PrimaryLocationCountry: 'FR',
        secondaryLocations: [{ LocationName: 'London', CountryCode: 'GB' }],
      };
      return Response.json({
        items: [
          {
            TotalJobsCount: 2,
            requisitionList: [job, { ...job, Id: 112, ExternalPostedEndDate: '2020-03-01' }],
          },
        ],
      });
    },
  );
  assert.deepEqual(result.registered, [link]);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].location, 'London');
});
test('explicit tier filters and excluded boards trigger no discovery requests', async () => {
  let calls = 0;
  for (const opts of [{ tierFilter: 'fortune500' }, { tierFilter: 'top_uk' }, { atsFilter: 'amazon' }]) {
    const r = await discover(opts, () => {
      calls++;
      throw Error();
    });
    assert.deepEqual(r.jobs, []);
  }
  assert.equal(calls, 0);
});
