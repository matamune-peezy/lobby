function range(rows, key) {
  const values = rows.map(row => row[key]).filter(n => n !== undefined);
  if (!values.length) return '—';
  const fmt = n => n === -Infinity ? 'ND' : n === Infinity ? (key === 'settle' ? 'unsettled' : 'lost') : String(+n.toFixed(key === 'settle' ? 2 : 1));
  const ends = [Math.min(...values), Math.max(...values)].map(fmt);
  return [...new Set(ends)].join('…');
}

export function report(results) {
  const groups = new Map();
  for (const row of results) {
    const key = row.name;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const table = [];
  let failed = false;
  for (const key of [...groups.keys()].sort()) {
    const rows = groups.get(key);
    const off = rows.filter(row => !row.cancel);
    const on = rows.filter(row => row.cancel);
    const broken = rows.some(row => row.error) || !on.length || on.length !== off.length;
    const failures = on.filter(row => row.settle > 1.5 || row.loss > 6 || row.kept < 6);
    failed ||= broken > 0 || failures.length > 0;
    table.push({
      room: key, 'off dB': range(off, 'level'), 'on dB': range(on, 'level'),
      'on peak': range(on, 'peak'), 'settle s': range(on, 'settle'),
      'B off loss': range(off, 'loss'), 'B on loss': range(on, 'loss'), 'at mic /8': range(on, 'micKept'), 'at A /8': range(on, 'kept'),
      result: broken ? 'BROKEN' : failures.length ? 'FAIL ' + failures.length + '/' + on.length : 'PASS',
    });
    for (const f of failures) {
      const why = [];
      if (f.settle > 1.5) why.push('echo ' + (isFinite(f.settle) ? f.settle + ' s' : 'unsettled'));
      if (f.loss > 6 || f.kept < 6) why.push('B kept ' + f.kept + '/8' + (f.kept ? ', loss ' + range([f], 'loss') + ' dB' : ''));
      console.error(key + ' #' + f.seed + ' — ' + why.join(', '));
    }
  }
  console.table(table);
  console.log('Ranges over repeats. ND = no matched echo. Settle = worst recovery including delay change.');
  return failed;
}
