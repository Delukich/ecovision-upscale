const ProgressBar = ({ value }) => {
  const clamped = Math.max(0, Math.min(100, value ?? 0));
  const width = `${clamped}%`;
  return (
    <div className="progress">
      <div className="progress__inner" style={{ width }} />
      <span className="progress__label">{clamped}%</span>
    </div>
  );
};

export default ProgressBar;
