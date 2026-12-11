// Some notes, tasks and conversation are marked as kept from a brain:
//   'ai'     saved with "local:". No AI ever sees it.
//   'cloud'  said to "ollama:". Ollama, on this PC, may; the cloud may not.
// Everything saved without one of those words has no mark, as always.
//
// `reader` is the brain asking: 'ollama', or anything else for the cloud. Not
// knowing counts as the cloud, so a forgotten argument can't leak.
function maySee(item, reader) {
  if (!item?.keptFrom) return true;
  return item.keptFrom === 'cloud' && reader === 'ollama';
}

module.exports = { maySee };
