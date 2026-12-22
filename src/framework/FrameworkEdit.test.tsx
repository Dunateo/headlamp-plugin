import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { FrameworkEdit, FrameworkNew } from './FrameworkEdit';

const mocks = vi.hoisted(() => ({
  // SelfSubjectAccessReviews and ConfigMap creation
  post: vi.fn(),
  put: vi.fn(),
  saveConfigMap: vi.fn(),
  enqueueSnackbar: vi.fn(),
  saveToFile: vi.fn(),
  copyToClipboard: vi.fn(),
  existing: {} as any,
}));

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  K8s: { ResourceClasses: { ConfigMap: { useGet: () => [{ jsonData: mocks.existing }] } } },
}));
vi.mock('@kinvolk/headlamp-plugin/lib/ApiProxy', () => ({
  ApiError: Error,
  post: mocks.post,
  put: mocks.put,
}));
vi.mock('@kinvolk/headlamp-plugin/lib/Utils', () => ({ getCluster: () => 'cluster-a' }));
vi.mock('@kinvolk/headlamp-plugin/lib/CommonComponents', () => ({
  SectionBox: ({ children }: any) => <section>{children}</section>,
  NameValueTable: ({ rows }: any) => (
    <div>
      {rows.map((row: any) => (
        <div key={row.name}>{row.value}</div>
      ))}
    </div>
  ),
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: mocks.enqueueSnackbar }) }));
vi.mock('../custom-objects/api-queries', () => ({
  checkUniqueness: async () => true,
  useKubescapeNamespace: () => ({ kubeScapeNamespace: 'kubescape', error: null, loading: false }),
}));
vi.mock('../common/filedialog', () => ({ saveToFile: mocks.saveToFile }));
vi.mock('../common/clipboard', () => ({ copyToClipboard: mocks.copyToClipboard }));
vi.mock('../common/PluginHelper', () => ({ getKubescapePluginUrl: async () => '' }));
vi.mock('../compliance/Compliance', () => ({ complianceSeverity: () => 'High' }));
vi.mock('../common/url', () => ({ getURLSegments: () => ['dev-framework-abc123'] }));
vi.mock('../model', () => ({ customObjectLabel: 'kubescape.io/custom-object' }));
vi.mock('../rego', () => ({
  defaultFrameworkNames: ['NSA'],
  useRegoData: () => ({
    controls: [
      {
        controlID: 'C-0016',
        name: 'Allow privilege escalation',
        baseScore: 6,
        rulesNames: ['rule-allow-privilege-escalation'],
        rules: [],
      },
    ],
    frameworks: [{ name: 'NSA', controls: [{ controlID: 'C-0016' }] }],
    loading: false,
  }),
}));

// Validation of the API server for metadata.name of a ConfigMap and for label values
const dns1123Subdomain = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
const labelValue = /^(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?$/;

const regoRules = [{ name: 'rule-allow-privilege-escalation', rule: 'package armo_builtins' }];

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => structuredClone(regoRules) }))
  );
  mocks.saveToFile.mockReset();
  mocks.copyToClipboard.mockReset().mockResolvedValue(undefined);
  mocks.enqueueSnackbar.mockReset();
  mocks.saveConfigMap
    .mockReset()
    .mockImplementation((_url: string, body: any) =>
      Promise.resolve({ ...body, metadata: { ...body.metadata, uid: 'new-uid' } })
    );
  mocks.post
    .mockReset()
    .mockImplementation((url: string, body: any) =>
      url.includes('selfsubjectaccessreviews')
        ? Promise.resolve({ status: { allowed: true } })
        : mocks.saveConfigMap(url, body)
    );
  mocks.put.mockReset();
  mocks.existing = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'dev-framework-abc123', namespace: 'kubescape', uid: 'u1', labels: {} },
    data: { name: 'Dev', description: '', controlsIDs: '["C-0016"]' },
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const saveButton = () =>
  screen.findByRole('button', { name: 'Save policy as a Configmap in k8s cluster' });

async function createFramework(name: string) {
  render(
    <MemoryRouter>
      <FrameworkNew />
    </MemoryRouter>
  );
  fireEvent.change(screen.getByPlaceholderText('Enter Framework Name'), {
    target: { value: name },
  });
  // the first checkboxes select all controls, the next one is C-0016
  fireEvent.click(screen.getAllByRole('checkbox')[2]);
  fireEvent.click(await saveButton());
}

it.each([
  ['Dev', 'dev'],
  ['Dev Framework', 'dev-framework'],
  ['My Dev Framework', 'my-dev-framework'],
  ['My  Dev Framework', 'my-dev-framework'],
])('creates a ConfigMap that Kubernetes accepts for %j', async (name, kubernetesName) => {
  await createFramework(name);

  await waitFor(() => expect(mocks.saveConfigMap).toHaveBeenCalledTimes(1));
  const [url, configMap] = mocks.saveConfigMap.mock.calls[0];
  expect(url).toBe('/api/v1/namespaces/kubescape/configmaps');
  expect(configMap.metadata.name).toMatch(new RegExp(`^${kubernetesName}-framework-[a-z0-9]+$`));
  expect(configMap.metadata.name).toMatch(dns1123Subdomain);
  expect(configMap.metadata.labels['app.kubernetes.io/name']).toBe(kubernetesName);
  expect(configMap.metadata.labels['kubescape.io/custom-object']).toBe('framework');
  expect(configMap.data.name).toBe(name);
  await waitFor(() =>
    expect(mocks.enqueueSnackbar).toHaveBeenCalledWith(`${name} saved successfully`, {
      variant: 'success',
    })
  );
});

it('keeps the label of a long name within 63 characters and the full name in the data', async () => {
  // 64 characters, and the cut at 63 would end with a dash
  const name = `${'a'.repeat(62)} ${'b'.repeat(70)}`;
  await createFramework(name);

  await waitFor(() => expect(mocks.saveConfigMap).toHaveBeenCalledTimes(1));
  const configMap = mocks.saveConfigMap.mock.calls[0][1];
  const label = configMap.metadata.labels['app.kubernetes.io/name'];
  expect(label).toBe('a'.repeat(62));
  expect(label).toMatch(labelValue);
  expect(configMap.metadata.name).toMatch(dns1123Subdomain);
  expect(configMap.metadata.name.length).toBeLessThanOrEqual(253);
  expect(configMap.data.name).toBe(name);
});

it('shows a failed creation and keeps the form usable', async () => {
  mocks.saveConfigMap.mockRejectedValueOnce(
    new Error('Unprocessable Entity - ConfigMap "dev-framework-x" is invalid')
  );
  await createFramework('Dev Framework');

  expect(
    await screen.findByText(
      'Failed to save Dev Framework: Unprocessable Entity - ConfigMap "dev-framework-x" is invalid'
    )
  ).toBeTruthy();
  expect(mocks.enqueueSnackbar).not.toHaveBeenCalled();
  expect((screen.getByPlaceholderText('Enter Framework Name') as HTMLInputElement).value).toBe(
    'Dev Framework'
  );

  // a second attempt goes through
  fireEvent.click(await saveButton());
  await waitFor(() =>
    expect(mocks.enqueueSnackbar).toHaveBeenCalledWith('Dev Framework saved successfully', {
      variant: 'success',
    })
  );
  expect(screen.queryByText(/Failed to save/)).toBeNull();
});

it('shows a failed update of an existing framework', async () => {
  mocks.put.mockRejectedValueOnce(new Error('Conflict - the object has been modified'));
  render(
    <MemoryRouter>
      <FrameworkEdit />
    </MemoryRouter>
  );
  fireEvent.change(screen.getByPlaceholderText('Enter Framework Name'), {
    target: { value: 'Dev Framework' },
  });
  fireEvent.click(await saveButton());

  expect(
    await screen.findByText('Failed to save Dev Framework: Conflict - the object has been modified')
  ).toBeTruthy();
  expect(mocks.put).toHaveBeenCalledWith(
    '/api/v1/namespaces/kubescape/configmaps/dev-framework-abc123',
    expect.objectContaining({ data: expect.objectContaining({ name: 'Dev Framework' }) })
  );
  expect(mocks.enqueueSnackbar).not.toHaveBeenCalled();
  expect((screen.getByPlaceholderText('Enter Framework Name') as HTMLInputElement).value).toBe(
    'Dev Framework'
  );
});

const customControl = {
  controlID: 'C-9001',
  name: 'No latest tag',
  description: 'Images are pinned to a version',
  rules: [{ name: 'no-latest', rule: 'package armo_builtins\ndeny[msga] { false }' }],
};

function renderEdit() {
  render(
    <MemoryRouter>
      <FrameworkEdit />
    </MemoryRouter>
  );
}

it('saves the framework file of Kubescape with the rules of each control', async () => {
  await createFramework('Dev');

  await waitFor(() => expect(mocks.saveConfigMap).toHaveBeenCalledTimes(1));
  const { data } = mocks.saveConfigMap.mock.calls[0][1];
  expect(data.controlsIDs).toBe('["C-0016"]');
  const document = JSON.parse(data['framework.json']);
  expect(document).toMatchObject({ name: 'Dev', controlsIDs: ['C-0016'] });
  expect(document.controls[0]).toMatchObject({ controlID: 'C-0016', rules: regoRules });
});

it('shows the custom controls of the framework file and saves them with their rules', async () => {
  mocks.existing.data['framework.json'] = JSON.stringify({
    name: 'Dev',
    controls: [customControl],
    controlsIDs: ['C-0016', 'C-9001'],
  });
  mocks.put.mockImplementation(async (_url: string, body: any) => body);
  renderEdit();

  expect(await screen.findByText('No latest tag')).toBeTruthy();
  expect(screen.getByText('Custom (1 rules)')).toBeTruthy();
  // the saved framework can be mounted for the operator
  expect(
    screen.getByText(/mountPath: \/home\/nonroot\/.kubescape\/dev-framework-abc123.json/)
  ).toBeTruthy();

  fireEvent.click(await saveButton());
  await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(1));
  const { data } = mocks.put.mock.calls[0][1];
  expect(JSON.parse(data.controlsIDs)).toEqual(['C-0016', 'C-9001']);
  const document = JSON.parse(data['framework.json']);
  expect(document.controls.map((control: any) => control.rules)).toEqual([
    regoRules,
    customControl.rules,
  ]);
});

it('tells that a framework saved without a framework file is not scanned', async () => {
  renderEdit();
  expect(
    await screen.findByText(/Without a framework file, and so not scanned: Dev\./)
  ).toBeTruthy();
  expect(screen.queryByText(/mountPath/)).toBeNull();
});

it('imports a framework file of Kubescape with its custom controls', async () => {
  render(
    <MemoryRouter>
      <FrameworkNew />
    </MemoryRouter>
  );
  const file = new File(
    [
      JSON.stringify({
        name: 'Imported',
        description: 'From a file',
        controls: [customControl],
        controlsIDs: ['C-0016'],
      }),
    ],
    'imported.json',
    { type: 'application/json' }
  );
  fireEvent.change(screen.getByTestId('framework-import'), { target: { files: [file] } });

  await waitFor(() =>
    expect(mocks.enqueueSnackbar).toHaveBeenCalledWith(
      'Imported 2 controls from imported.json, 1 of them not in the regolibrary. Save to write them to the cluster.',
      { variant: 'success' }
    )
  );
  expect((screen.getByPlaceholderText('Enter Framework Name') as HTMLInputElement).value).toBe(
    'Imported'
  );
  expect(screen.getByText('No latest tag')).toBeTruthy();

  fireEvent.click(await saveButton());
  await waitFor(() => expect(mocks.saveConfigMap).toHaveBeenCalledTimes(1));
  const { data } = mocks.saveConfigMap.mock.calls[0][1];
  expect(data).toMatchObject({ name: 'Imported', description: 'From a file' });
  expect(JSON.parse(data.controlsIDs)).toEqual(['C-0016', 'C-9001']);
});

it('shows why a file cannot be imported', async () => {
  renderEdit();
  const file = new File(['{"controls":[]}'], 'broken.json');
  fireEvent.change(await screen.findByTestId('framework-import'), { target: { files: [file] } });
  expect(
    await screen.findByText(/Unable to import broken.json: The framework has no name./)
  ).toBeTruthy();
});

it('refuses a framework that a ConfigMap cannot hold', async () => {
  render(
    <MemoryRouter>
      <FrameworkNew />
    </MemoryRouter>
  );
  const bigControl = {
    ...customControl,
    rules: [{ name: 'big', rule: 'x'.repeat(1024 * 1024) }],
  };
  const file = new File([JSON.stringify({ name: 'Big', controls: [bigControl] })], 'big.json');
  fireEvent.change(screen.getByTestId('framework-import'), { target: { files: [file] } });
  expect(await screen.findByText('No latest tag')).toBeTruthy();
  fireEvent.click(await saveButton());

  expect(await screen.findByText(/more than the 1024 KiB a ConfigMap can hold/)).toBeTruthy();
  expect(mocks.saveConfigMap).not.toHaveBeenCalled();
});

it.each(['NSA', 'nsa'])('refuses %j, the name of a framework of Kubescape', async name => {
  await createFramework(name);
  expect(
    await screen.findByText(
      `${name} is the name of a framework of Kubescape. Please choose another name.`
    )
  ).toBeTruthy();
  expect(mocks.saveConfigMap).not.toHaveBeenCalled();
});
