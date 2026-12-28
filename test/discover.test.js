'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { discoverLatest } = require('../scripts/update/discover');

const manifest = {
  dataset: {
    discoveryUrl: 'https://data.gov.ro/api/3/action/package_search?q=siruta&sort=metadata_modified+desc&start=0&rows=100',
    organization: 'institutul-national-de-statistica',
    titlePattern: '^SIRUTA_s1[ _-](?<year>\\d{4})$',
    resourceFormat: 'CSV',
    license: 'CC-BY-4.0',
  },
};

function dataset(year, suffix = 'a', license = 'CC-BY-4.0', modifiedAt = `${year}-08-11T11:42:48.571937`) {
  return {
    id: `dataset-${year}-${suffix}`,
    title: `SIRUTA_s1 ${year}`,
    organization: { name: 'institutul-national-de-statistica' },
    license_id: license,
    metadata_modified: modifiedAt,
    resources: [
      {
        id: `resource-${year}-${suffix}`,
        format: 'csv',
        state: 'active',
        url: `https://example.test/siruta_s1_${year}_${suffix}.csv`,
        size: 892897,
      },
      {
        id: `doc-${year}-${suffix}`,
        format: 'DOC',
        state: 'active',
        url: `https://example.test/metodologie_${year}.doc`,
        size: 160768,
      },
    ],
  };
}

function ckanResponse(results, count = results.length) {
  return new Response(
    JSON.stringify({
      success: true,
      result: { count, results },
    }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }
  );
}

function fakeFetch(response) {
  return async () => response;
}

function unrelated(index) {
  return {
    id: `unrelated-${index}`,
    title: `Alt set de date ${index}`,
    license_id: 'other',
    metadata_modified: '2026-09-01T00:00:00',
    resources: [],
  };
}

function pagedFetch(pages) {
  const calls = [];
  const fetchImpl = async input => {
    const url = new URL(input);
    calls.push(url);
    const start = Number(url.searchParams.get('start'));
    assert.ok(pages.has(start), `Pagină CKAN neașteptată: start=${start}`);
    return ckanResponse(pages.get(start), pages.count);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('selects the newest SIRUTA S1 dataset from CKAN', async () => {
  const response = ckanResponse([
    dataset(2025, 'a'),
    dataset(2026, 'a'),
    {
      id: 'unrelated',
      title: 'SIRUTA_an 2026',
      license_id: 'uk-ogl',
      metadata_modified: '2026-09-01T00:00:00',
      resources: [],
    },
  ]);
  const selected = await discoverLatest(manifest, fakeFetch(response));
  assert.deepEqual(selected, {
    datasetId: 'dataset-2026-a',
    resourceId: 'resource-2026-a',
    title: 'SIRUTA_s1 2026',
    year: 2026,
    modifiedAt: '2026-08-11T11:42:48.571937',
    url: 'https://example.test/siruta_s1_2026_a.csv',
    license: 'CC-BY-4.0',
    size: 892897,
  });
});

test('paginates package_search and selects a newer dataset from a later page', async () => {
  const firstPage = [dataset(2026, 'a'), ...Array.from({ length: 99 }, (_, index) => unrelated(index))];
  const pages = new Map([
    [0, firstPage],
    [100, [dataset(2027, 'later')]],
  ]);
  pages.count = 101;
  const fetchImpl = pagedFetch(pages);

  const selected = await discoverLatest(manifest, fetchImpl);

  assert.equal(selected.datasetId, 'dataset-2027-later');
  assert.equal(fetchImpl.calls[0].toString(), manifest.dataset.discoveryUrl);
  assert.deepEqual(
    fetchImpl.calls.map(url => ({
      q: url.searchParams.get('q'),
      sort: url.searchParams.get('sort'),
      hasFq: url.searchParams.has('fq'),
      start: url.searchParams.get('start'),
      rows: url.searchParams.get('rows'),
    })),
    [
      {
        q: 'siruta',
        sort: 'metadata_modified desc',
        hasFq: false,
        start: '0',
        rows: '100',
      },
      {
        q: 'siruta',
        sort: 'metadata_modified desc',
        hasFq: false,
        start: '100',
        rows: '100',
      },
    ]
  );
});

test('rejects an equally current ambiguous dataset found on a later page', async () => {
  const firstPage = [dataset(2026, 'a'), ...Array.from({ length: 99 }, (_, index) => unrelated(index))];
  const pages = new Map([
    [0, firstPage],
    [100, [dataset(2026, 'b')]],
  ]);
  pages.count = 101;
  const fetchImpl = pagedFetch(pages);

  await assert.rejects(discoverLatest(manifest, fetchImpl), /Selecție ambiguă.*2026/);
  assert.deepEqual(fetchImpl.calls.map(url => url.searchParams.get('start')), ['0', '100']);
});

test('rejects a truncated CKAN result before selecting a dataset', async () => {
  const pages = new Map([
    [0, [dataset(2026, 'a'), ...Array.from({ length: 99 }, (_, index) => unrelated(index))]],
    [100, []],
  ]);
  pages.count = 101;

  await assert.rejects(discoverLatest(manifest, pagedFetch(pages)), /trunchiat|inconsistent/i);
});

test('reports the CKAN operation, request URL and nested cause when fetch rejects', async () => {
  const nested = Object.assign(new Error('Connect Timeout Error'), {
    code: 'UND_ERR_CONNECT_TIMEOUT',
  });
  const rejection = new TypeError('fetch failed', { cause: nested });

  await assert.rejects(
    discoverLatest(manifest, async () => {
      throw rejection;
    }, { attempts: 3, delayMs: 0 }),
    error => {
      assert.match(error.message, /Descoperirea CKAN/);
      assert.ok(error.message.includes(manifest.dataset.discoveryUrl));
      assert.match(error.message, /fetch failed/);
      assert.match(error.message, /UND_ERR_CONNECT_TIMEOUT/);
      assert.match(error.message, /Connect Timeout Error/);
      assert.equal(error.cause, rejection);
      return true;
    }
  );
});

test('respects a positive rows query parameter from discoveryUrl and rejects invalid rows', async () => {
  const customManifest = {
    dataset: {
      ...manifest.dataset,
      discoveryUrl: 'https://data.gov.ro/api/3/action/package_search?q=siruta&sort=metadata_modified+desc&start=0&rows=2',
    },
  };
  const pages = new Map([
    [0, [dataset(2025, 'a'), unrelated(0)]],
    [2, [dataset(2026, 'b')]],
  ]);
  pages.count = 3;
  const fetchImpl = pagedFetch(pages);

  const selected = await discoverLatest(customManifest, fetchImpl);
  assert.equal(selected.datasetId, 'dataset-2026-b');
  assert.deepEqual(
    fetchImpl.calls.map(url => ({ start: url.searchParams.get('start'), rows: url.searchParams.get('rows') })),
    [{ start: '0', rows: '2' }, { start: '2', rows: '2' }]
  );

  for (const badRows of ['0', '-5', 'abc', '']) {
    await assert.rejects(
      discoverLatest({
        dataset: {
          ...manifest.dataset,
          discoveryUrl: `https://data.gov.ro/api/3/action/package_search?q=siruta&rows=${badRows}`,
        },
      }, async () => {
        throw new Error('nu trebuie apelat');
      }),
      /rows/i
    );
  }
});

test('retries transient CKAN fetch failures and succeeds on a later attempt', async () => {
  const nested = Object.assign(new Error('Connect Timeout Error'), {
    code: 'UND_ERR_CONNECT_TIMEOUT',
  });
  const rejection = new TypeError('fetch failed', { cause: nested });
  let calls = 0;
  const response = ckanResponse([dataset(2026, 'a')]);

  const selected = await discoverLatest(manifest, async () => {
    calls++;
    if (calls < 3) throw rejection;
    return response;
  }, { attempts: 3, delayMs: 0 });

  assert.equal(selected.datasetId, 'dataset-2026-a');
  assert.equal(calls, 3);
});

test('rejects a title-matching SIRUTA S1 package from the wrong organization', async () => {
  const wrongOrganization = dataset(2027, 'wrong-org');
  wrongOrganization.organization = { name: 'alta-organizatie' };

  await assert.rejects(
    discoverLatest(manifest, fakeFetch(ckanResponse([wrongOrganization]))),
    /organizație.*alta-organizatie.*institutul-national-de-statistica/i
  );
});

test('rejects two equally current matching datasets', async () => {
  const response = ckanResponse([dataset(2026, 'a'), dataset(2026, 'b')]);
  await assert.rejects(
    discoverLatest(manifest, fakeFetch(response)),
    /Selecție ambiguă.*2026/
  );
});

test('rejects a non-CC-BY dataset', async () => {
  await assert.rejects(
    discoverLatest(manifest, fakeFetch(ckanResponse([dataset(2026, 'a', 'other')]))),
    /licență/
  );
});

test('rejects when a matching dataset lacks a single active CSV resource', async () => {
  const broken = dataset(2026, 'a');
  broken.resources = [];
  await assert.rejects(
    discoverLatest(manifest, fakeFetch(ckanResponse([broken]))),
    /exact un CSV activ/
  );
});
