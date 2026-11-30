const ProgressBar = ({ value, label = 'Task progress' }) => {
  const numericValue = Number.isFinite(value) ? value : 0;
  const clamped = Math.round(Math.max(0, Math.min(100, numericValue)));
  const width = `${clamped}%`;
  return (
    <div
      className="progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
    >
      <div className="progress__inner" style={{ width }} />
      <span className="progress__label" aria-hidden="true">{clamped}%</span>
    </div>
  );
};

export default ProgressBar;
