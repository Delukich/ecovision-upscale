import { Link } from 'react-router-dom';

const NotFoundPage = () => (
  <div className="auth-page">
    <div className="auth-brand" aria-label="EcoVision Upscale">
      <p className="auth-brand__name">EcoVision Upscale</p>
      <p className="auth-brand__tagline">Image upscaling workspace</p>
    </div>
    <section className="card auth-card" aria-labelledby="not-found-title">
      <h1 className="card__title" id="not-found-title">Page not found</h1>
      <p className="card__subtitle">We couldn’t find the page you’re looking for.</p>
      <Link className="button" to="/">
        Return to overview
      </Link>
    </section>
  </div>
);

export default NotFoundPage;
