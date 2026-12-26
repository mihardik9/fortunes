import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankJobs } from '../src/relevance.ts';

const job = (title, snippet = '') => ({ title, snippet, company: 'Example' });
for (const [role, basics, skill] of [
  ['Software Engineer', 'Git, Python, REST APIs', 'Java'],
  ['DevOps Engineer', 'Linux, Docker, CI/CD', 'Kubernetes'],
  ['Data Analyst', 'Excel, SQL, Tableau', 'Power BI'],
  ['Data Engineer', 'Spark, ETL, Kafka', 'Airflow'],
]) {
  test(role, () => {
    const jobs = Object.freeze([job('Sales'), job(role), job(role, basics), job(role, skill), job(skill + ' ' + role)]);
    assert.equal(rankJobs(jobs, role)[0], jobs[2]);
    for (const ranked of [rankJobs(jobs, role, skill), rankJobs(jobs, role + ' ' + skill)]) {
      assert.deepEqual(ranked.slice(0, 2), [jobs[4], jobs[3]]);
      assert.deepEqual(ranked.map(j => jobs.indexOf(j)).sort(), [0, 1, 2, 3, 4]);
    }
  });
}

test('Java is distinct from JavaScript and stable ties retain duplicates', () => {
  const js = job('JavaScript Software Engineer');
  const java = job('Software Engineer', 'Java 17');
  const jobs = [js, java, js];
  assert.deepEqual(rankJobs(jobs, 'software', 'JAVA'), [java, js, js]);
  assert.deepEqual(rankJobs(jobs, 'unmatched'), jobs);
});

test('more preferred skills win even when split across title and snippet', () => {
  const jobs = [job('SQL Analyst'), job('Data Analyst', 'SQL, Tableau')];
  assert.equal(rankJobs(jobs, 'data analyst', 'SQL, Tableau')[0], jobs[1]);
});
