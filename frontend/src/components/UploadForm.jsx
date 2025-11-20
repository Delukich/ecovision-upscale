import { useRef, useState } from 'react';

const MAX_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_PIXELS = 20_000_000;
const ALLOWED_TYPES = ['image/jpeg', 'image/png'];

const getPixelCount = (file) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const totalPixels = img.width * img.height;
      URL.revokeObjectURL(url);
      resolve({ width: img.width, height: img.height, totalPixels });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unable to read image metadata.'));
    };
    img.src = url;
  });

const UploadForm = ({ onUpload }) => {
  const inputRef = useRef(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [error, setError] = useState('');
  const [scale, setScale] = useState('2');
  const [uploading, setUploading] = useState(false);

  const reset = () => {
    setSelectedFile(null);
    setUploading(false);
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const handleFileChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) {
      setSelectedFile(null);
      return;
    }

    // Enforce client-side limit before the request hits the API.
    if (file.size > MAX_SIZE_BYTES) {
      setError('File exceeds the 5MB limit.');
      event.target.value = '';
      return;
    }

    // Block unsupported image formats early for instant feedback.
    if (!ALLOWED_TYPES.includes(file.type)) {
      setError('Unsupported file type. Choose JPEG or PNG.');
      event.target.value = '';
      return;
    }

    try {
      const meta = await getPixelCount(file);
      if (meta.totalPixels > MAX_PIXELS) {
        setError('Image exceeds the supported 20 megapixel limit.');
        event.target.value = '';
        return;
      }
    } catch (metaError) {
      setError(metaError.message);
      event.target.value = '';
      return;
    }

    setError('');
    setSelectedFile(file);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!selectedFile) {
      setError('Select a file before uploading.');
      return;
    }

    setError('');
    setUploading(true);

    try {
      const formData = new FormData();
      formData.append('image', selectedFile);
      formData.append('scale', scale);
      await onUpload(formData);
      reset();
    } catch (uploadError) {
      setError(uploadError.message || 'Upload failed.');
      setUploading(false);
    }
  };

  return (
    <form className="card" onSubmit={handleSubmit}>
      <h2 className="card__title">Upload Imagery for Upscale</h2>
      <p className="card__subtitle">JPEG or PNG up to 5MB / 20MP. Larger files are rejected immediately.</p>
      <input ref={inputRef} type="file" accept={ALLOWED_TYPES.join(',')} onChange={handleFileChange} />
      <label className="form-field" style={{ marginTop: '12px' }}>
        <span>Upscale factor</span>
        <select value={scale} onChange={(event) => setScale(event.target.value)}>
          <option value="2">Upscale ×2</option>
          <option value="3">Upscale ×3</option>
          <option value="4">Upscale ×4</option>
        </select>
      </label>
      <p className="card__hint">
        Every job simulates a 5-minute processing window so the dashboard has time to stream live progress and queue
        position updates.
      </p>
      {selectedFile ? <p className="card__hint">Selected: {selectedFile.name}</p> : null}
      {error ? <p className="card__error">{error}</p> : null}
      <button type="submit" className="button" disabled={uploading}>
        {uploading ? 'Uploading...' : 'Submit for Analysis'}
      </button>
    </form>
  );
};

export default UploadForm;
