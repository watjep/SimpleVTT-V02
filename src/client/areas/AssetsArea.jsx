import { CROAKER_CAVE } from '../samples.js';

export default function AssetsArea() {
  return (
    <div className="content">
      <div className="placeholder">
        <h2>Assets</h2>
        <p>Raw files every other area can use: images, sounds, text, PDFs and fonts, in folders, with "Open to Players" per folder. This area ports the V01 Asset Library (folders, upload, URL import with safety checks) and adds PDF and font assets. It needs the server, which comes with the Data Sets and Play work.</p>
        <h4>Sample content found in the artifacts folder</h4>
        <div className="row" style={{ alignItems: 'flex-start' }}>
          {[['Player map', CROAKER_CAVE.player], ['GM map', CROAKER_CAVE.gm]].map(([label, src]) => (
            <figure key={label} className="card" style={{ margin: 0, width: 260 }}>
              <img src={src} alt={`${CROAKER_CAVE.name} ${label}`} style={{ width: '100%', borderRadius: 4 }} />
              <figcaption className="muted">{CROAKER_CAVE.name}: {label}</figcaption>
            </figure>
          ))}
        </div>
        <p className="muted" style={{ marginTop: 12 }}>Also there: the SRD 5.2 PDF and two D&amp;D Beyond character sheets, for the Rule Set and the character importer.</p>
      </div>
    </div>
  );
}
