import type { JobResult } from './types';

const profiles = [
  {
    role: /\bdata (?:platform |warehouse )?engineer(?:ing|s)?\b/,
    related: /\b(?:etl developer|analytics engineer|big data developer|data architect)\b/,
    skills: 'sql python spark airflow dbt etl elt kafka snowflake databricks bigquery redshift scala aws azure gcp pipelines',
  },
  {
    role: /\bdata (?:analysts?|analytics|analysis)\b/,
    related: /\b(?:bi analyst|business intelligence|reporting analyst|insights analyst|analytics analyst)\b/,
    skills: 'sql excel powerbi tableau python r statistics dashboards reporting looker visualization',
  },
  {
    role: /\bdevops\b/,
    related: /\b(?:site reliability|sre|platform engineer|cloud engineer|infrastructure engineer)\b/,
    skills: 'linux aws azure gcp terraform docker kubernetes cicd jenkins ansible bash python git githubactions helm prometheus',
  },
  {
    role: /\bsoftware\b/,
    software: true,
    related: /\b(?:(?:backend|frontend|fullstack|web|application) (?:developer|engineer)|developer|programmer|swe)\b/,
    skills: 'java python javascript typescript c++ c# .net go rust sql git api testing react nodejs spring boot docker algorithms',
  },
];

function normalize(value: string) {
  return value.toLowerCase().replace(/-/g, ' ')
    .replace(/\b(dev ops|power bi|full stack|back end|front end|github actions)\b/g, s => s.replace(' ', ''))
    .replace(/\bci[\s/-]+cd\b/g, 'cicd')
    .replace(/\bnode\.?js\b/g, 'nodejs')
    .replace(/\bk8s\b/g, 'kubernetes')
    .replace(/\b(?:pyspark|apache spark)\b/g, 'spark')
    .replace(/\bjava\s*\d+\b/g, 'java')
    .replace(/\bapis\b/g, 'api')
    .replace(/\bgolang\b/g, 'go')
    .replace(/\bvisualisation\b/g, 'visualization')
    .replace(/\bdotnet\b/g, '.net')
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .replace(/\.(?!net\b)/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

const knownSkills = new Set(profiles.flatMap(p => p.skills.split(' ')));

export function rankJobs<T extends Pick<JobResult, 'title' | 'snippet' | 'company'>>(
  jobs: T[], query: string, preferred = ''
): T[] {
  const search = normalize(query);
  const profile = profiles.find(p => p.role.test(search));
  const terms = [...new Set(search.split(' ').filter(t => t && !/^(and|with|for|in|uk|jobs?)$/.test(t)))];
  const focus = new Set([...terms.filter(t => knownSkills.has(t)), ...normalize(preferred).split(' ').filter(Boolean)]);
  const basics = profile?.skills.split(' ') ?? [];

  function score(job: T) {
    const title = normalize(job.title);
    const snippet = normalize(job.snippet || '');
    const titleWords = new Set(title.split(' '));
    const details = new Set(snippet.split(' '));
    let matches = 0;
    let prominent = 0;
    for (const skill of focus) {
      if (titleWords.has(skill)) prominent++;
      if (titleWords.has(skill) || details.has(skill)) matches++;
    }
    const direct = profile?.role.test(title);
    const related = profile?.related.test(title);
    let fit = direct ? 60 : related ? 42 : 0;
    if (direct && profile?.software && !/\b(engineer|developer|development|engineering|programmer)\b/.test(title)) fit = 20;
    if (search && (' ' + title + ' ').includes(' ' + search + ' ')) fit += 18;
    if (search && normalize(job.company || '') === search) fit += 30;
    for (const term of terms) {
      if (titleWords.has(term)) fit += 6;
      else if (details.has(term)) fit += 1;
    }
    for (const skill of basics) {
      if (titleWords.has(skill)) fit += 4;
      else if (details.has(skill)) fit += 2;
    }
    return { job, matches, prominent, fit };
  }

  // Stable ties keep the existing order, including new jobs on refresh.
  return jobs.map(score).sort((a, b) =>
    b.matches - a.matches || b.prominent - a.prominent || b.fit - a.fit
  ).map(row => row.job);
}
