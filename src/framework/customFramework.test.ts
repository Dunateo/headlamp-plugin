import { vi } from 'vitest';
import {
  buildFrameworkDocument,
  configMapDataBytes,
  frameworkConfigMapData,
  frameworkFileKey,
  operatorHelmValues,
  parseFrameworkDocument,
  readCustomFramework,
} from './customFramework';

vi.mock('../common/PluginHelper', () => ({ getKubescapePluginUrl: async () => '/plugin' }));

const bundled: any[] = [
  {
    controlID: 'C-0016',
    name: 'Allow privilege escalation',
    description: 'From the regolibrary',
    rulesNames: ['rule-allow-privilege-escalation'],
    rules: [],
  },
  { controlID: 'C-0017', name: 'Immutable container filesystem', rulesNames: ['immutable'] },
];

const customControl = {
  controlID: 'C-9001',
  name: 'No latest tag',
  description: 'Images are pinned',
  rules: [{ name: 'no-latest', rule: 'package armo_builtins\ndeny[msga] { false }' }],
};

const configMap = (data: Record<string, string>) => ({
  metadata: { name: 'team-framework-abc123' },
  data,
});

describe('readCustomFramework', () => {
  it('reads a ConfigMap of IDs from the regolibrary', () => {
    const framework = readCustomFramework(
      configMap({ name: 'Team', description: 'Ours', controlsIDs: '["C-0016"]' }),
      bundled
    );
    expect(framework).toMatchObject({
      name: 'Team',
      description: 'Ours',
      configmapManifestName: 'team-framework-abc123',
      hasFrameworkFile: false,
    });
    expect(framework.controls).toEqual([bundled[0]]);
  });

  it('keeps IDs that the regolibrary does not know instead of leaving them out', () => {
    const framework = readCustomFramework(
      configMap({ name: 'Team', controlsIDs: '["C-0016","C-9001"]' }),
      bundled
    );
    expect(framework.controls.map(control => [control.controlID, control.name])).toEqual([
      ['C-0016', 'Allow privilege escalation'],
      ['C-9001', 'C-9001'],
    ]);
  });

  it('links the custom controls of the framework file to their description and rules', () => {
    const document = {
      name: 'Team',
      controls: [customControl, { controlID: 'C-0016', description: 'Our wording' }],
      controlsIDs: ['C-9001', 'C-0016'],
    };
    const framework = readCustomFramework(
      configMap({
        name: 'Team',
        controlsIDs: '["C-0016"]',
        [frameworkFileKey]: JSON.stringify(document),
      }),
      bundled
    );
    expect(framework.hasFrameworkFile).toBe(true);
    expect(framework.controls[0]).toMatchObject(customControl);
    // the file describes the control the operator scans, the regolibrary fills in the rest
    expect(framework.controls[1]).toMatchObject({
      controlID: 'C-0016',
      name: 'Allow privilege escalation',
      description: 'Our wording',
      rulesNames: ['rule-allow-privilege-escalation'],
    });
  });

  it('falls back to the IDs when the framework file is broken', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const framework = readCustomFramework(
      configMap({ name: 'Team', controlsIDs: '["C-0017"]', [frameworkFileKey]: '{' }),
      bundled
    );
    expect(framework.hasFrameworkFile).toBe(false);
    expect(framework.controls.map(control => control.controlID)).toEqual(['C-0017']);
  });
});

describe('parseFrameworkDocument', () => {
  it('reads controls and IDs in any case of the key', () => {
    const framework = parseFrameworkDocument(
      JSON.stringify({ name: 'Team', controls: [customControl], ControlsIDs: ['C-0016'] })
    );
    expect(framework.controls).toEqual([customControl]);
    expect(framework.ControlsIDs).toEqual(['C-0016']);
  });

  it.each([
    ['not json', 'The file is not JSON'],
    ['[]', 'it must be a JSON object'],
    ['{"controls":[]}', 'The framework has no name.'],
    ['{"name":"Team"}', 'The framework has no controls.'],
    ['{"name":"Team","controls":{}}', 'The controls of the framework must be a list.'],
    ['{"name":"Team","controls":[{"name":"x"}]}', 'Control 1 of the framework has no controlID.'],
    ['{"name":"Team","controlsIDs":[1]}', 'must be a list of IDs'],
  ])('rejects %s', (text, message) => {
    expect(() => parseFrameworkDocument(text)).toThrow(message);
  });
});

describe('buildFrameworkDocument', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue({
      ok: true,
      json: async () => [{ name: 'rule-allow-privilege-escalation', rule: 'package a' }],
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds the rules of the regolibrary and keeps those of custom controls', async () => {
    const document = await buildFrameworkDocument({ name: 'Team', description: 'Ours' }, [
      bundled[0],
      customControl as any,
    ]);
    expect(fetchMock).toHaveBeenCalledWith('/plugin/rego-rules.json');
    expect(document.controlsIDs).toEqual(['C-0016', 'C-9001']);
    expect(document.controls[0].rules).toEqual([
      { name: 'rule-allow-privilege-escalation', rule: 'package a' },
    ]);
    expect(document.controls[1].rules).toEqual(customControl.rules);

    const data = frameworkConfigMapData({ name: 'Team', description: 'Ours' }, document);
    expect(data).toMatchObject({
      name: 'Team',
      description: 'Ours',
      controlsIDs: '["C-0016","C-9001"]',
    });
    expect(JSON.parse(data[frameworkFileKey])).toEqual(document);
  });

  it('refuses controls that would have no rules to scan', async () => {
    await expect(
      buildFrameworkDocument({ name: 'Team' }, [bundled[1], { controlID: 'C-9002' } as any])
    ).rejects.toThrow('No rego rules for C-0017, C-9002.');
  });
});

it('counts the bytes of the ConfigMap data', () => {
  expect(configMapDataBytes({ a: 'bc', é: 'é' })).toBe(3 + 4);
});

it('mounts each framework file in the artifacts folder of Kubescape', () => {
  expect(operatorHelmValues(['team-framework-abc123', `${'x'.repeat(70)}-framework-def456`]))
    .toBe(`kubescape:
  downloadArtifacts: false
  volumes:
    - name: team-framework-abc123
      configMap:
        name: team-framework-abc123
    - name: ${'x'.repeat(46)}-framework-def456
      configMap:
        name: ${'x'.repeat(70)}-framework-def456
  volumeMounts:
    - name: team-framework-abc123
      mountPath: /home/nonroot/.kubescape/team-framework-abc123.json
      subPath: framework.json
      readOnly: true
    - name: ${'x'.repeat(46)}-framework-def456
      mountPath: /home/nonroot/.kubescape/${'x'.repeat(70)}-framework-def456.json
      subPath: framework.json
      readOnly: true
`);
});
