import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import { fetchCustomFrameworks, useControls } from './customControls';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  // the custom framework ConfigMaps per cluster
  configMaps: {} as Record<string, any[]>,
}));

vi.mock('@kinvolk/headlamp-plugin/lib/ApiProxy', () => ({ request: mocks.request }));
vi.mock('../model', () => ({ customObjectLabel: 'kubescape.io/custom-object' }));
vi.mock('../rego', () => ({
  useRegoData: () => ({ controls: bundled, loading: false }),
}));

const bundled = [{ controlID: 'C-0016', name: 'Allow privilege escalation' }];

function frameworkConfigMap(name: string, controls: any[]) {
  return {
    metadata: { name: `${name.toLowerCase()}-framework-abc123` },
    data: {
      name,
      controlsIDs: JSON.stringify(controls.map(control => control.controlID)),
      'framework.json': JSON.stringify({ name, controls }),
    },
  };
}

beforeEach(() => {
  mocks.configMaps = {
    'cluster-a': [frameworkConfigMap('Team', [{ controlID: 'C-9001', name: 'No latest tag' }])],
    'cluster-b': [
      frameworkConfigMap('Team', [{ controlID: 'C-9002', name: 'Other team' }]),
      frameworkConfigMap('Platform', [
        { controlID: 'C-0016', name: 'Our wording' },
        { controlID: 'C-9003', name: 'Signed images' },
      ]),
    ],
  };
  mocks.request.mockReset().mockImplementation(async (url: string, params: any) => {
    expect(url).toBe('api/v1/configmaps?labelSelector=kubescape.io%2Fcustom-object%3Dframework');
    return { items: structuredClone(mocks.configMaps[params.cluster] ?? []) };
  });
});
afterEach(cleanup);

it('reads the custom frameworks of every cluster, once per name', async () => {
  const frameworks = await fetchCustomFrameworks(bundled as any, ['cluster-a', 'cluster-b']);
  expect(mocks.request.mock.calls.map(([, params]) => params)).toEqual([
    { cluster: 'cluster-a' },
    { cluster: 'cluster-b' },
  ]);
  expect(frameworks.map(framework => framework.name)).toEqual(['Team', 'Platform']);
});

function ControlNames(props: { clusters: string[] }) {
  const { controls, loading } = useControls(props.clusters);
  return <p>{loading ? 'loading' : controls.map(control => control.name).join(', ')}</p>;
}

it('adds the controls only custom frameworks describe, and reads them again on each mount', async () => {
  const { unmount } = render(<ControlNames clusters={['cluster-b']} />);
  expect(
    await screen.findByText('Allow privilege escalation, Other team, Signed images')
  ).toBeTruthy();
  unmount();

  // a framework changed since: the last frameworks show at once, then the new ones
  mocks.configMaps['cluster-b'] = [
    frameworkConfigMap('Team', [{ controlID: 'C-9004', name: 'Renamed' }]),
  ];
  render(<ControlNames clusters={['cluster-b']} />);
  expect(screen.getByText('Allow privilege escalation, Other team, Signed images')).toBeTruthy();
  await waitFor(() => expect(screen.getByText('Allow privilege escalation, Renamed')).toBeTruthy());
});
