import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ScopedFs } from '../src/bridge/node-fs';
import {
  DesignSpacePathError,
  DesignSpaceStore,
  parseDesignSpaceXml,
  readDesignSpace,
  serializeDesignSpaceXml,
  validateDesignSpaceDocument,
  writeDesignSpace,
  type DesignSpaceDocument,
} from '../src/core/designspace-store';
import { cleanupDir, makeTempDir, nodeRawFs, pathModule } from './helpers/node-fs';

function sampleXml(overrides: Partial<Record<'source' | 'instance', string>> = {}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<designspace format="5.0">
  <axes>
    <axis tag="wght" name="Weight" minimum="100" default="400" maximum="900"/>
  </axes>
  <sources>
    <source filename="masters/Light.ufo" name="Light" familyname="SCCTLM Test" stylename="Light">
      <location><dimension name="Weight" xvalue="300"/></location>
    </source>
    <source filename="${overrides.source ?? 'masters/Bold.ufo'}" name="Bold" familyname="SCCTLM Test" stylename="Bold">
      <location><dimension name="Weight" xvalue="700"/></location>
    </source>
  </sources>
  <instances>
    <instance name="Light" familyname="SCCTLM Test" stylename="Light">
      <location><dimension name="Weight" xvalue="300"/></location>
    </instance>
    <instance name="Regular" familyname="SCCTLM Test" stylename="Regular">
      <location><dimension name="Weight" xvalue="400"/></location>
    </instance>
    <instance name="Bold" familyname="SCCTLM Test" stylename="Bold"${overrides.instance ? ` filename="${overrides.instance}"` : ''}>
      <location><dimension name="Weight" xvalue="700"/></location>
    </instance>
  </instances>
</designspace>
`;
}

const sampleDoc: DesignSpaceDocument = {
  formatVersion: '5.0',
  axes: [{ tag: 'wght', name: 'Weight', min: 100, default: 400, max: 900 }],
  sources: [
    {
      name: 'Light',
      familyName: 'SCCTLM Test',
      styleName: 'Light',
      location: { wght: 300 },
      filename: 'masters/Light.ufo',
    },
    {
      name: 'Bold',
      familyName: 'SCCTLM Test',
      styleName: 'Bold',
      location: { wght: 700 },
      filename: 'masters/Bold.ufo',
    },
  ],
  instances: [
    { name: 'Light', familyName: 'SCCTLM Test', styleName: 'Light', location: { wght: 300 } },
    { name: 'Regular', familyName: 'SCCTLM Test', styleName: 'Regular', location: { wght: 400 } },
    { name: 'Bold', familyName: 'SCCTLM Test', styleName: 'Bold', location: { wght: 700 } },
  ],
};

describe('designspace-store (DesignSpace v5 XML)', () => {
  let dir: string;
  let fs: ScopedFs;

  beforeEach(() => {
    dir = makeTempDir();
    fs = new ScopedFs(nodeRawFs, dir, pathModule);
    mkdirSync(join(dir, 'masters', 'Light.ufo'), { recursive: true });
    mkdirSync(join(dir, 'masters', 'Bold.ufo'), { recursive: true });
  });

  afterEach(() => {
    cleanupDir(dir);
  });

  it('parses and serializes standard DesignSpace v5 axes, sources and instances', () => {
    const doc = parseDesignSpaceXml(sampleXml());
    expect(doc.axes).toEqual(sampleDoc.axes);
    expect(doc.sources).toEqual(sampleDoc.sources);
    expect(doc.instances).toEqual(sampleDoc.instances);
    const xml = serializeDesignSpaceXml(doc);
    expect(xml).toContain('<designspace format="5.0">');
    expect(xml).toContain('<axis tag="wght" name="Weight" minimum="100" default="400" maximum="900"/>');
    expect(xml).toContain('<source filename="masters/Light.ufo" name="Light" familyname="SCCTLM Test" stylename="Light">');
    expect(xml).toContain('<dimension name="Weight" xvalue="300"/>');
    expect(xml).toContain('<instance name="Regular" familyname="SCCTLM Test" stylename="Regular">');
    expect(parseDesignSpaceXml(xml)).toEqual(doc);
  });

  it('writes and reads .designspace files atomically through ScopedFs', async () => {
    const store = new DesignSpaceStore(fs);
    await store.save(sampleDoc);
    expect(existsSync(join(dir, 'font.designspace'))).toBe(true);
    const raw = readFileSync(join(dir, 'font.designspace'), 'utf8');
    expect(raw).toContain('<designspace format="5.0">');
    const loaded = await store.load();
    expect(loaded).toEqual(sampleDoc);
    const loaded2 = await readDesignSpace(fs, 'font.designspace');
    expect(loaded2.instances.map((i) => i.styleName)).toEqual(['Light', 'Regular', 'Bold']);
  });

  it('rejects source path traversal, drive letters, UNC and absolute paths', () => {
    const badSources = [
      '../escape.ufo',
      'masters/../../escape.ufo',
      'C:\\Windows\\escape.ufo',
      '\\\\server\\share\\escape.ufo',
      '/absolute/escape.ufo',
      'masters\\..\\escape.ufo',
      'masters/Light.ufo:ads',
    ];
    for (const bad of badSources) {
      expect(() => parseDesignSpaceXml(sampleXml({ source: bad })), bad).toThrow(DesignSpacePathError);
    }
    expect(() =>
      validateDesignSpaceDocument({
        ...sampleDoc,
        sources: [{ ...sampleDoc.sources[0], filename: '../escape.ufo' }, sampleDoc.sources[1]],
      }),
    ).toThrow(DesignSpacePathError);
  });

  it('rejects instance filename traversal and write output traversal', async () => {
    expect(() => parseDesignSpaceXml(sampleXml({ instance: '../escape.ufo' }))).toThrow(
      DesignSpacePathError,
    );
    const badDoc: DesignSpaceDocument = {
      ...sampleDoc,
      instances: [{ ...sampleDoc.instances[0], filename: '..\\escape.ufo' }],
    };
    expect(() => serializeDesignSpaceXml(badDoc)).toThrow(DesignSpacePathError);
    await expect(writeDesignSpace(fs, '../escape.designspace', sampleDoc)).rejects.toThrow(
      DesignSpacePathError,
    );
  });

  it('rejects DTD and XXE declarations', () => {
    const hostile = sampleXml().replace(
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE designspace [<!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">]>',
    );
    expect(() => parseDesignSpaceXml(hostile)).toThrow(/DTD|entity/i);
    const ref = sampleXml().replace('<axes>', '<axes><!-- &xxe; -->');
    expect(() => parseDesignSpaceXml(ref)).toThrow(/entity/i);
  });

  it('rejects symlinks/junctions escaping the project root', async () => {
    const outside = join(dir, '..', `outside-${Date.now()}`);
    mkdirSync(outside, { recursive: true });
    const link = join(dir, 'masters', 'Linked.ufo');
    try {
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      // Symlink/junction privileges unavailable on this machine.
      cleanupDir(outside);
      return;
    }
    try {
      await writeDesignSpace(fs, 'font.designspace', sampleDoc);
      const xml = sampleXml({ source: 'masters/Linked.ufo' });
      writeFileSync(join(dir, 'font.designspace'), xml, 'utf8');
      await expect(readDesignSpace(fs, 'font.designspace')).rejects.toThrow(DesignSpacePathError);
      expect(() => parseDesignSpaceXml(xml)).not.toThrow();
    } finally {
      cleanupDir(outside);
    }
  });

  it('validates axis ranges, duplicates and numeric values', () => {
    const duplicateTag = sampleXml().replace('tag="wght"', 'tag="wght"').replace(
      '<axis tag="wght" name="Weight" minimum="100" default="400" maximum="900"/>',
      '<axis tag="wght" name="Weight" minimum="100" default="400" maximum="900"/><axis tag="wght" name="Other" minimum="0" default="0" maximum="1"/>',
    );
    expect(() => parseDesignSpaceXml(duplicateTag)).toThrow(/Duplicate axis tag/i);

    const badDefault = sampleXml().replace('default="400"', 'default="950"');
    expect(() => parseDesignSpaceXml(badDefault)).toThrow(/default must lie within/i);

    const badTag = sampleXml().replace('tag="wght"', 'tag="w"');
    expect(() => parseDesignSpaceXml(badTag)).toThrow(/Invalid|4 ASCII|tag/i);

    expect(() =>
      validateDesignSpaceDocument({
        ...sampleDoc,
        axes: [{ ...sampleDoc.axes[0], max: 50 }],
      }),
    ).toThrow(/min must be < max/i);
  });
});
