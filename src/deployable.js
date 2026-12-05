// Tagi do wdrożenia: tagi obrazu z rejestru (to je Cloudron faktycznie pobierze) + tagi git repozytorium
export async function listDeployableTags({ git, repo, target, registries }) {
  const image = target.registry
    ? await registries.client(target.registry).listTags(target.image)
    : { tags: [], status: 'none' };
  let gitTags = [];
  try { gitTags = await git.listTagNames(repo); } catch (e) { if (!image.tags.length) throw e; }
  let warning = null;
  if (image.status === 'none') warning = { key: 'warnings.no_registry' };
  else if (image.status !== 'ok') warning = { key: 'warnings.registry_unreadable', params: { image: target.full } };
  return { names: [...new Set([...image.tags, ...gitTags])], imageTags: image.tags, warning };
}
