export default function ModuleEditorArea({ ruleSet }) {
  return (
    <div className="content">
      <div className="placeholder">
        <h2>Module Editor</h2>
        <p>Builds modules: maps with hot spots and token placements, story pages, characters, mobs and loot. It reads the Rule Set ({ruleSet?.name ?? 'none'}), the Data Sets and the Assets, and saves the module format below, which follows Foundry VTT's Adventure so Foundry modules import nearly one to one.</p>
        <div className="card">
          <h4>Module format v1</h4>
          <ul>
            <li><code>manifest.json</code>: name, version, author, the Rule Set it needs (id and version), format version</li>
            <li><code>assets/</code>: images, sounds, text and PDFs, by relative path</li>
            <li><code>data/</code>: Data Set entries the module adds, each tagged with its Rule Set kind</li>
            <li><code>story/</code>: pages in Markdown, linking other entries by id</li>
            <li><code>maps/</code>: one JSON file per map: Player and GM image, grid, hot spots, token placements</li>
            <li><code>tree.json</code>: folder order as the GM sees it</li>
          </ul>
        </div>
        <p className="muted">Next: port V01's Battle maps, hot spots and Story pages onto this format; then the Foundry VTT importer.</p>
      </div>
    </div>
  );
}
