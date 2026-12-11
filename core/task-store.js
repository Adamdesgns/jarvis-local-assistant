const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { keyWords, matchScore } = require('./match-words');

const REPEAT_STEPS = { daily: 1, weekly: 7, monthly: 30 };

function nextDueDate(dueAt, repeat, from = new Date()) {
  if (!REPEAT_STEPS[repeat]) return null;
  const next = new Date(dueAt || from);
  // Roll forward until the next occurrence is in the future, so a task
  // completed days late does not immediately come back overdue.
  while (next <= from) {
    if (repeat === 'monthly') next.setMonth(next.getMonth() + 1);
    else next.setDate(next.getDate() + REPEAT_STEPS[repeat]);
  }
  return next.toISOString();
}

class TaskStore {
  constructor(userDataPath) {
    this.filePath = path.join(userDataPath, 'tasks.json');
    this.items = this.#load();
  }

  #load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  #persist() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.items, null, 2), 'utf8');
  }

  add(input) {
    const task = {
      id: crypto.randomUUID(),
      title: String(input.title || '').trim(),
      project: String(input.project || 'general').toLowerCase(),
      priority: input.priority || 'normal',
      repeat: REPEAT_STEPS[input.repeat] ? input.repeat : null,
      dueAt: input.dueAt || null,
      status: 'open',
      notified: false,
      createdAt: new Date().toISOString(),
      completedAt: null,
      // See core/kept-from.js.
      ...(input.keptFrom ? { keptFrom: input.keptFrom } : {})
    };
    if (!task.title) throw new Error('A task needs a title.');
    this.items.unshift(task);
    this.#persist();
    return task;
  }

  list(filters = {}) {
    return this.items
      .filter((task) => !filters.status || task.status === filters.status)
      .filter((task) => !filters.project || task.project === filters.project)
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
        if (a.dueAt && b.dueAt) return new Date(a.dueAt) - new Date(b.dueAt);
        return new Date(b.createdAt) - new Date(a.createdAt);
      });
  }

  update(id, patch) {
    const task = this.items.find((item) => item.id === id);
    if (!task) return null;
    for (const key of ['title', 'project', 'priority', 'dueAt', 'status', 'notified', 'repeat']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) task[key] = patch[key];
    }
    if (patch.status === 'done') {
      task.completedAt = new Date().toISOString();
      // A completed repeating task schedules its own next occurrence.
      if (task.repeat) {
        this.add({
          title: task.title,
          project: task.project,
          priority: task.priority,
          repeat: task.repeat,
          keptFrom: task.keptFrom,
          dueAt: nextDueDate(task.dueAt, task.repeat)
        });
        task.repeat = null;
      }
    }
    if (patch.status === 'open') task.completedAt = null;
    this.#persist();
    return task;
  }

  remove(id) {
    const before = this.items.length;
    this.items = this.items.filter((item) => item.id !== id);
    if (this.items.length !== before) this.#persist();
    return this.items.length !== before;
  }

  // Closing a task must hit the one that was meant: no key word in common
  // means no match, rather than whichever task happened to sort first.
  find(query) {
    const words = keyWords(query);
    return this.items
      .filter((task) => task.status === 'open')
      .map((task) => ({ task, score: matchScore(words, task.title) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.task || null;
  }

  dueForNotification(now = new Date()) {
    return this.items.filter((task) =>
      task.status === 'open' && task.dueAt && !task.notified && new Date(task.dueAt) <= now
    );
  }

  // Merge imported tasks, skipping ones that already exist by title + due date.
  importTasks(items = []) {
    let added = 0;
    for (const item of items) {
      if (!item || !String(item.title || '').trim()) continue;
      const exists = this.items.some((task) => task.title === item.title && task.dueAt === (item.dueAt || null) && task.status === (item.status || 'open'));
      if (exists) continue;
      this.items.push({
        id: crypto.randomUUID(),
        title: String(item.title).trim(),
        project: String(item.project || 'general').toLowerCase(),
        priority: item.priority || 'normal',
        repeat: REPEAT_STEPS[item.repeat] ? item.repeat : null,
        dueAt: item.dueAt || null,
        status: item.status === 'done' ? 'done' : 'open',
        notified: Boolean(item.notified),
        createdAt: item.createdAt || new Date().toISOString(),
        completedAt: item.completedAt || null
      });
      added += 1;
    }
    if (added) this.#persist();
    return added;
  }

  summary() {
    const open = this.items.filter((task) => task.status === 'open');
    const overdue = open.filter((task) => task.dueAt && new Date(task.dueAt) < new Date());
    return { open: open.length, overdue: overdue.length, tasks: this.list({ status: 'open' }).slice(0, 8) };
  }
}

module.exports = { TaskStore, nextDueDate };
