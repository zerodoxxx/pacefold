/* The input contains one source's recorded daily counts within the selected range. */
const DAY = 86400000;
const dateAt = time => new Date(time).toISOString().slice(0, 10);

function calculate(steps) {
  const observations = [...steps].map(([date, count]) => ({
    date, count, time: Date.parse(`${date}T00:00:00.000Z`)
  })).sort((a, b) => a.time - b.time);
  let n = 0, meanX = 0, meanY = 0, varianceX = 0, covariance = 0;
  const scored = [];

  for (let i = 1; i < observations.length; i++) {
    const previous = observations[i - 1], current = observations[i];
    if (current.time - previous.time !== DAY) continue;
    const x = previous.count, y = current.count;
    if (n >= 20 && varianceX > 0) {
      const slope = covariance / varianceX;
      scored.push({date: current.date, actual: y,
        prediction: Math.max(0, meanY + slope * (x - meanX)), baseline: meanY});
    }
    n++;
    const dx = x - meanX;
    meanX += dx / n;
    const dy = y - meanY;
    meanY += dy / n;
    varianceX += dx * (x - meanX);
    covariance += dx * (y - meanY);
  }
  return {observations, n, meanX, meanY, varianceX, covariance, scored};
}

export function walkForward(steps) {
  return calculate(steps).scored;
}

export function predict(steps) {
  const {observations, n, meanX, meanY, varianceX, covariance, scored} = calculate(steps);
  const trials = scored.length;
  const mae = trials ? scored.reduce((sum, row) => sum + Math.abs(row.actual - row.prediction), 0) / trials : null;
  const baselineMae = trials ? scored.reduce((sum, row) => sum + Math.abs(row.actual - row.baseline), 0) / trials : null;
  const gain = baselineMae > 0 ? 1 - mae / baselineMae : null;
  const useful = trials >= 10 && gain !== null && gain >= 0.1 && varianceX > 0;
  const slope = useful ? covariance / varianceX : null;
  const last = observations.at(-1);
  return {pairs: n, trials, useful, mae, baselineMae, gain, slope,
    forecast: useful ? Math.max(0, meanY + slope * (last.count - meanX)) : null,
    date: useful ? dateAt(last.time + DAY) : null};
}
