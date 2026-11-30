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
  const validationSequence = useRef(0);
  const [selectedFile, setSelectedFile] = useState(null);
  const [error, setError] = useState('');
  const [scale, setScale] = useState('2');
  const [validating, setValidating] = useState(false);
  const [uploading, setUploading] = useState(false);

  const reset = () => {
    validationSequence.current += 1;
    setSelectedFile(null);
    setError('');
    setValidating(false);
    setUploading(false);
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const handleFileChange = async (event) => {
    const requestId = ++validationSequence.current;
    const file = event.target.files?.[0];
    if (!file) {
      setSelectedFile(null);
      setError('');
      setValidating(false);
      return;
    }

    setSelectedFile(null);
    setError('');
    setValidating(true);

    const rejectFile = (message) => {
      if (requestId !== validationSequence.current) return;
      setSelectedFile(null);
      setError(message);
      setValidating(false);
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    };

    // Enforce client-side limit before the request hits the API.
    if (file.size > MAX_SIZE_BYTES) {
      rejectFile('This image exceeds the 5 MB file-size limit.');
      return;
    }

    // Block unsupported image formats early for instant feedback.
    if (!ALLOWED_TYPES.includes(file.type)) {
      rejectFile('Unsupported file type. Choose a JPEG or PNG image.');
      return;
    }

    try {
      const meta = await getPixelCount(file);
      if (requestId !== validationSequence.current) return;
      if (meta.totalPixels > MAX_PIXELS) {
        rejectFile('This image exceeds the 20-megapixel limit.');
        return;
      }
    } catch (metaError) {
      rejectFile(metaError.message);
      return;
    }

    if (requestId !== validationSequence.current) return;
    setError('');
    setSelectedFile(file);
    setValidating(false);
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
    <form className="card" onSubmit={handleSubmit} aria-labelledby="upload-title">
      <h2 className="card__title" id="upload-title">Upload an image</h2>
      <p className="card__subtitle" id="upload-guidance">
        Choose a JPEG or PNG image up to 5 MB and 20 megapixels.
      </p>
      <div className="form-field">
        <span>Image file</span>
      </div>
      <div className="file-picker">
        <input
          ref={inputRef}
          id="image-upload"
          className="file-input__native"
          type="file"
          accept={ALLOWED_TYPES.join(',')}
          onChange={handleFileChange}
          disabled={uploading}
          aria-describedby={`upload-guidance${error ? ' upload-error' : ''}`}
          aria-invalid={Boolean(error)}
          aria-hidden="true"
          tabIndex={-1}
        />
        <button
          type="button"
          className="button button--secondary file-picker__button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
          aria-describedby="upload-guidance"
        >
          Choose file
        </button>
        <span className="file-picker__filename">
          {selectedFile?.name || (validating ? inputRef.current?.files?.[0]?.name : null) || 'No file chosen'}
        </span>
      </div>
      {validating ? <p className="card__hint" role="status">Checking image dimensions…</p> : null}
      <label className="form-field">
        <span>Upscale factor</span>
        <select value={scale} onChange={(event) => setScale(event.target.value)} disabled={uploading}>
          <option value="2">Upscale ×2</option>
          <option value="3">Upscale ×3</option>
          <option value="4">Upscale ×4</option>
        </select>
      </label>
      <p className="card__hint">
        Upscaling uses Sharp interpolation and sharpening; it is traditional image resizing, not AI super-resolution.
      </p>
      {selectedFile ? <p className="card__hint" role="status">Selected: {selectedFile.name}</p> : null}
      {error ? <p className="card__error" id="upload-error" role="alert">{error}</p> : null}
      <button type="submit" className="button" disabled={uploading || validating || !selectedFile}>
        {uploading ? 'Uploading…' : 'Start upscaling'}
      </button>
    </form>
  );
};

export default UploadForm;
