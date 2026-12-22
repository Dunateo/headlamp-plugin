/*
  The custom frameworks of the clusters, and the controls they describe that are not in the
  regolibrary that comes with the plugin.
*/
import { request } from '@kinvolk/headlamp-plugin/lib/ApiProxy';
import { useEffect, useMemo, useState } from 'react';
import { customObjectLabel } from '../model';
import { Control, useRegoData } from '../rego';
import { CustomFramework, readCustomFramework } from './customFramework';

// the last custom frameworks read per cluster, shown while they are read again
const customFrameworksByCluster = new Map<string, CustomFramework[]>();

/**
 * Reads the custom frameworks of a cluster from their ConfigMaps. A failed read gives no
 * frameworks, as the pages that show them also work without.
 *
 * @param cluster - The cluster to read, the current cluster when left out.
 */
export async function fetchClusterCustomFrameworks(
  bundledControls: Control[],
  cluster?: string
): Promise<CustomFramework[]> {
  const queryParams = new URLSearchParams();
  queryParams.append('labelSelector', `${customObjectLabel}=framework`);
  const response = await request(
    `api/v1/configmaps?${queryParams.toString()}`,
    cluster ? { cluster } : {}
  ).catch(error => {
    console.error(error);
  });

  const frameworks: CustomFramework[] = (response?.items ?? []).map((configMap: any) =>
    readCustomFramework(configMap, bundledControls)
  );
  customFrameworksByCluster.set(cluster ?? '', frameworks);
  return frameworks;
}

/**
 * Reads the custom frameworks of the clusters. A framework of the same name in several
 * clusters is listed once, as the pages select frameworks by name.
 */
export async function fetchCustomFrameworks(
  bundledControls: Control[],
  clusters: string[]
): Promise<CustomFramework[]> {
  const perCluster = await Promise.all(
    clusters.map(cluster => fetchClusterCustomFrameworks(bundledControls, cluster))
  );
  return uniqueByName(perCluster.flat());
}

function uniqueByName(frameworks: CustomFramework[]): CustomFramework[] {
  const byName = new Map<string, CustomFramework>();
  for (const framework of frameworks) {
    if (!byName.has(framework.name)) byName.set(framework.name, framework);
  }
  return [...byName.values()];
}

/**
 * The controls of the regolibrary with those that only the custom frameworks of the clusters
 * describe, so that their scan results show a name and description. A bundled control keeps
 * its own description, as custom frameworks could describe it differently. The frameworks
 * last read are used at once and read again, so that changes made since show.
 */
export function useControls(clusters: string[]): { controls: Control[]; loading: boolean } {
  const { controls, loading } = useRegoData();
  const clustersKey = clusters.join(',');
  const cached = () =>
    clusters.every(cluster => customFrameworksByCluster.has(cluster))
      ? clusters.flatMap(cluster => customFrameworksByCluster.get(cluster) ?? [])
      : undefined;
  const [customFrameworks, setCustomFrameworks] = useState(cached);

  useEffect(() => {
    if (loading) return;
    let active = true;
    setCustomFrameworks(cached());
    fetchCustomFrameworks(controls, clusters).then(frameworks => {
      if (active) setCustomFrameworks(frameworks);
    });
    return () => {
      active = false;
    };
    // clustersKey covers clusters, which can be a new array on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, controls, clustersKey]);

  const allControls = useMemo(
    () => (customFrameworks ? [...controls, ...customControls(customFrameworks, controls)] : []),
    [controls, customFrameworks]
  );

  if (loading || !customFrameworks) return { controls, loading: true };
  return { controls: allControls, loading: false };
}

function customControls(frameworks: CustomFramework[], bundledControls: Control[]): Control[] {
  const bundledIDs = new Set(bundledControls.map(control => control.controlID));
  const byID = new Map<string, Control>();
  for (const framework of frameworks) {
    for (const control of framework.controls) {
      if (!byID.has(control.controlID) && !bundledIDs.has(control.controlID)) {
        byID.set(control.controlID, control);
      }
    }
  }
  return [...byID.values()];
}
