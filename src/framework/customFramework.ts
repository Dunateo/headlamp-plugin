/*
  The ConfigMap of a custom framework.

  A custom framework is a ConfigMap in the Kubescape namespace with the label
  `kubescape.io/custom-object=framework`. Its keys `name`, `description` and `controlsIDs` are
  what the plugin wrote before; the key `framework.json` holds the framework in the format of
  Kubescape (the frameworks of the regolibrary): its controls with their descriptions and rego
  rules. Kubescape reads that document when the file is mounted in `/home/nonroot/.kubescape`
  and the operator does not download its artifacts (`kubescape.downloadArtifacts: false`): it
  scans every framework file of that folder. The document is also what links control IDs that
  are not in the regolibrary to their name, description and rules.
*/
import { getKubescapePluginUrl } from '../common/PluginHelper';
import { Control, FrameWork, Rule } from '../rego';

// the key of the ConfigMap that holds the framework document of Kubescape
export const frameworkFileKey = 'framework.json';

// the folder where the kubescape pod of the operator reads its artifacts
export const kubescapeArtifactsPath = '/home/nonroot/.kubescape';

// Kubernetes keeps at most 1 MiB in the data of a ConfigMap
export const maxConfigMapDataBytes = 1024 * 1024;

/** A custom framework as the plugin reads it from its ConfigMap. */
export interface CustomFramework extends FrameWork {
  configmapManifestName: string;
  // whether the ConfigMap holds the framework file that the operator scans
  hasFrameworkFile: boolean;
}

/**
 * Reads the framework that a custom framework ConfigMap describes. Controls come from the
 * framework document of the ConfigMap, completed with the bundled regolibrary; a ConfigMap
 * without a document lists only IDs, which are looked up in the regolibrary. IDs that neither
 * describes are kept as controls with only an ID, rather than left out.
 */
export function readCustomFramework(
  configMap: { metadata: { name: string }; data?: Record<string, string> },
  bundledControls: Control[]
): CustomFramework {
  const data = configMap.data ?? {};
  let document: FrameWork | undefined;
  if (data[frameworkFileKey]) {
    try {
      document = parseFrameworkDocument(data[frameworkFileKey]);
    } catch (error) {
      console.error(`Ignoring ${frameworkFileKey} of ConfigMap ${configMap.metadata.name}`, error);
    }
  }

  const ids = document ? frameworkControlIDs(document) : parseControlIDs(data.controlsIDs);
  return {
    name: data.name || document?.name || configMap.metadata.name,
    description: data.description ?? document?.description,
    controls: resolveControls(ids, document?.controls ?? [], bundledControls),
    configmapManifestName: configMap.metadata.name,
    hasFrameworkFile: !!document,
  };
}

function parseControlIDs(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const ids = JSON.parse(value);
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch {
    console.error('Failed to parse controlsIDs of a custom framework');
    return [];
  }
}

// the IDs of the controls of a framework document, in the order of its list of IDs, and
// without duplicates
export function frameworkControlIDs(framework: FrameWork): string[] {
  return [
    ...new Set([
      ...(framework.ControlsIDs ?? []),
      ...framework.controls.map(control => control.controlID),
    ]),
  ];
}

/**
 * The controls with the IDs. A control described by the framework document is the one the
 * operator scans, so its fields take precedence over those of the bundled control.
 */
export function resolveControls(
  ids: string[],
  describedControls: Control[],
  bundledControls: Control[]
): Control[] {
  const described = new Map(describedControls.map(control => [control.controlID, control]));
  const bundled = new Map(bundledControls.map(control => [control.controlID, control]));
  return ids.map(id => {
    const control = described.get(id);
    const bundledControl = bundled.get(id);
    if (!control) return bundledControl ?? unknownControl(id);
    // the fields the file leaves out come from the regolibrary, or an empty control
    return { ...(bundledControl ?? unknownControl(id)), ...control };
  });
}

function unknownControl(controlID: string): Control {
  return {
    controlID,
    name: controlID,
    description: '',
    remediation: '',
    attributes: {},
    baseScore: 0,
    scanningScope: { matches: [] },
    rules: [],
  };
}

/**
 * Parses a framework file in the format of Kubescape, as `kubescape download framework` writes
 * it or the Download button of the editor. The controls are listed in `controls`, with their
 * rules, and/or by ID in `controlsIDs`.
 *
 * @throws An error that names what is missing, for a file that is not a framework.
 */
export function parseFrameworkDocument(text: string): FrameWork {
  let document: any;
  try {
    document = JSON.parse(text);
  } catch (error: any) {
    throw new Error(`The file is not JSON: ${error?.message ?? error}`);
  }
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('The file is not a Kubescape framework: it must be a JSON object.');
  }
  if (typeof document.name !== 'string' || !document.name.trim()) {
    throw new Error('The framework has no name.');
  }

  const controls: Control[] = [];
  if (document.controls !== undefined && document.controls !== null) {
    if (!Array.isArray(document.controls)) {
      throw new Error('The controls of the framework must be a list.');
    }
    document.controls.forEach((control: any, index: number) => {
      if (!control || typeof control.controlID !== 'string' || !control.controlID) {
        throw new Error(`Control ${index + 1} of the framework has no controlID.`);
      }
      // fields that are left out stay out, so that the regolibrary can fill them in
      const { rules, ...fields } = control;
      controls.push(Array.isArray(rules) ? { ...fields, rules } : fields);
    });
  }

  // Kubescape reads the JSON field names regardless of their case
  const idsKey = Object.keys(document).find(key => key.toLowerCase() === 'controlsids');
  const ids = idsKey ? document[idsKey] : undefined;
  if (ids !== undefined && ids !== null) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) {
      throw new Error('The controlsIDs of the framework must be a list of IDs.');
    }
  }
  if (controls.length === 0 && !ids?.length) {
    throw new Error('The framework has no controls.');
  }

  return {
    ...document,
    name: document.name,
    description: typeof document.description === 'string' ? document.description : undefined,
    controls,
    ControlsIDs: ids,
  };
}

let regoRulesPromise: Promise<Rule[]> | null = null;

/** The rego rules of the regolibrary that comes with the plugin, read once. */
export function fetchRegoRules(): Promise<Rule[]> {
  regoRulesPromise ??= getKubescapePluginUrl()
    .then(baseUrl => fetch(`${baseUrl}/rego-rules.json`))
    .then(response => {
      if (!response.ok) throw new Error(`HTTP status: ${response.status}`);
      return response.json() as Promise<Rule[]>;
    })
    .catch(error => {
      regoRulesPromise = null;
      throw error;
    });
  return regoRulesPromise;
}

/**
 * The framework in the format of Kubescape: each control with its rules. A control that has
 * rules keeps them (an imported control with its own rego); the others get the rules of the
 * regolibrary they name. The regolibrary is only read when a control needs it.
 *
 * @throws When a control names rules that the regolibrary cannot provide, as Kubescape would
 * then scan nothing for it.
 */
export async function buildFrameworkDocument(
  framework: Pick<FrameWork, 'name' | 'description' | 'attributes'>,
  controls: Control[]
) {
  const needRules = controls.some(control => !control.rules?.length && control.rulesNames?.length);
  const rules = needRules ? await fetchRegoRules() : [];
  const rulesByName = new Map(rules.map(rule => [rule.name, rule]));

  const documentControls = controls.map(control => {
    if (control.rules?.length || !control.rulesNames?.length) {
      return { ...control, rules: control.rules ?? [] };
    }
    const controlRules = control.rulesNames
      .map(name => rulesByName.get(name))
      .filter((rule): rule is Rule => !!rule);
    return { ...control, rules: controlRules };
  });

  const withoutRules = documentControls.filter(control => control.rules.length === 0);
  if (withoutRules.length > 0) {
    throw new Error(
      `No rego rules for ${withoutRules
        .map(control => control.controlID)
        .join(', ')}. Import a framework file that contains their rules.`
    );
  }

  return {
    name: framework.name,
    description: framework.description ?? '',
    ...(framework.attributes ? { attributes: framework.attributes } : {}),
    controls: documentControls,
    controlsIDs: documentControls.map(control => control.controlID),
  };
}

/** The data of the ConfigMap of a custom framework. */
export function frameworkConfigMapData(
  framework: Pick<FrameWork, 'name' | 'description'>,
  document: { controlsIDs: string[] }
): Record<string, string> {
  return {
    name: framework.name,
    description: framework.description ?? '',
    controlsIDs: JSON.stringify(document.controlsIDs),
    [frameworkFileKey]: JSON.stringify(document),
  };
}

/** The size that Kubernetes counts against the limit of a ConfigMap. */
export function configMapDataBytes(data: Record<string, string>): number {
  const encoder = new TextEncoder();
  return Object.entries(data).reduce(
    (size, [key, value]) => size + encoder.encode(key).length + encoder.encode(value).length,
    0
  );
}

// a volume name is a DNS label: at most 63 lowercase letters, digits and dashes
function volumeName(configMapName: string): string {
  const name = configMapName
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/^-+/, '');
  if (name.length <= 63) return name;
  // keep the end, where the plugin puts the random suffix that tells frameworks apart
  return name.substring(name.length - 63).replace(/^-+/, '');
}

/**
 * The Helm values of the Kubescape operator that mount the framework documents of the
 * ConfigMaps in the folder where Kubescape reads its artifacts. Each file is mounted on its own,
 * as mounting the ConfigMaps on the folder would hide the frameworks of the image.
 */
export function operatorHelmValues(configMapNames: string[]): string {
  const names = [...configMapNames].sort((a, b) => a.localeCompare(b));
  const volumes = names.map(
    name => `    - name: ${volumeName(name)}
      configMap:
        name: ${name}`
  );
  const mounts = names.map(
    name => `    - name: ${volumeName(name)}
      mountPath: ${kubescapeArtifactsPath}/${name}.json
      subPath: ${frameworkFileKey}
      readOnly: true`
  );
  return `kubescape:
  downloadArtifacts: false
  volumes:
${volumes.join('\n')}
  volumeMounts:
${mounts.join('\n')}
`;
}
