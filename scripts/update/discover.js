'use strict';
const assert = require('node:assert/strict');
const { fetchWithDiagnostics } = require('./network');

async function discoverLatest(manifest, fetchImpl = fetch, networkOptions = {}) {
  const config = manifest?.dataset;
  assert.ok(config, 'Configurația dataset lipsește din manifest.');
  const baseUrl = new URL(config.discoveryUrl);
  const rawRows = baseUrl.searchParams.get('rows');
  const rows = rawRows === null ? 100 : (/^\d+$/.test(rawRows) ? Number(rawRows) : NaN);
  assert.ok(
    Number.isSafeInteger(rows) && rows > 0,
    'Parametrul rows din discovery_url trebuie să fie un întreg pozitiv.'
  );
  const results = [];
  let count = null;

  for (let start = 0; count === null || start < count; start += rows) {
    const url = new URL(baseUrl);
    url.searchParams.set('start', String(start));
    url.searchParams.set('rows', String(rows));

    const response = await fetchWithDiagnostics(
      fetchImpl,
      url.toString(),
      'Descoperirea CKAN',
      networkOptions
    );
    assert.ok(response.ok, `Descoperirea CKAN a eșuat cu status ${response.status}.`);
    const payload = await response.json();
    assert.equal(payload?.success, true, 'Răspunsul CKAN nu indică succes.');
    const page = payload?.result?.results;
    const pageCount = payload?.result?.count;
    assert.ok(Array.isArray(page), 'Răspunsul CKAN nu conține lista de seturi de date.');
    assert.ok(
      Number.isSafeInteger(pageCount) && pageCount >= 0,
      'Răspunsul CKAN conține un număr total inconsistent.'
    );
    if (count === null) {
      count = pageCount;
    } else {
      assert.equal(pageCount, count, 'Răspunsul CKAN și-a schimbat numărul total între pagini.');
    }

    const expectedRows = Math.min(rows, count - start);
    if (page.length !== expectedRows) {
      throw new Error(
        `Răspuns CKAN trunchiat la start=${start}: așteptate ${expectedRows} rezultate, primite ${page.length}.`
      );
    }
    results.push(...page);
  }

  const matching = results.flatMap(pkg => {
    const match = new RegExp(config.titlePattern, 'i').exec(pkg.title);
    if (!match) return [];
    const organization = pkg.organization?.name ?? '<lipsește>';
    assert.equal(
      organization,
      config.organization,
      `${pkg.title}: organizație CKAN neașteptată ${organization}; așteptată ${config.organization}.`
    );
    assert.equal(pkg.license_id, config.license, `${pkg.title}: licență neașteptată.`);
    const resources = (pkg.resources || []).filter(item =>
      item.state === 'active' && String(item.format || '').toUpperCase() === config.resourceFormat
    );
    assert.equal(resources.length, 1, `${pkg.title}: trebuie să aibă exact un CSV activ.`);
    return [{ pkg, resource: resources[0], year: Number(match.groups.year) }];
  });
  matching.sort((a, b) =>
    b.year - a.year ||
    b.pkg.metadata_modified.localeCompare(a.pkg.metadata_modified)
  );
  assert.ok(matching.length, 'Nu a fost găsită nicio ediție SIRUTA S1.');
  if (matching[1]?.year === matching[0].year &&
      matching[1].pkg.metadata_modified === matching[0].pkg.metadata_modified) {
    throw new Error(`Selecție ambiguă pentru SIRUTA S1 ${matching[0].year}.`);
  }

  const selected = matching[0];
  assert.ok(selected.resource.url, `${selected.pkg.title}: URL-ul resursei CSV lipsește.`);
  return {
    datasetId: selected.pkg.id,
    resourceId: selected.resource.id,
    title: selected.pkg.title,
    year: selected.year,
    modifiedAt: selected.pkg.metadata_modified,
    url: selected.resource.url,
    license: selected.pkg.license_id,
    size: selected.resource.size ?? null,
  };
}

module.exports = { discoverLatest };
