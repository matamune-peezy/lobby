// Loaded before ride.js in a fresh isolated worker for one save. Only the packed tracks leave it.
// A track has a joint number, key count, then keys of frame number and three signed 16-bit values.
function bakeEmotes(code, joints) {
  const clips = [];
  function emote({ slot, name, duration, loop = false, fullBody = false, animate }) {
    if (!Number.isInteger(slot) || slot < 1 || slot > 8 || clips.some(c => c.slot === slot)) {
      throw Error('Give each emote a different slot from 1 to 8.');
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 24) throw Error('Use a name of 1 to 24 characters.');
    if (!Number.isFinite(duration) || duration < 0.2 || duration > 10) throw Error(name + ' needs a duration of 0.2 to 10 seconds.');
    if (typeof animate !== 'function' || typeof loop !== 'boolean' || typeof fullBody !== 'boolean') throw Error('Check animate, loop and fullBody for ' + name);
    const ms = Math.round(duration * 1000), frames = Math.ceil(ms / 50);
    const bytes = [1, Number(loop) + 2 * Number(fullBody), ms & 255, ms >> 8];
    const tracks = new Map();
    let frame = 0;
    function set(index, x, y = 0, z = 0) {
      const hips = index === joints.length;
      const point = [x, y, z].map(n => {
        if (!Number.isFinite(n) || Math.abs(n) > (hips ? 0.6 : 8 * Math.PI)) throw Error(name + ' has an invalid rotation or hip offset.');
        return Math.round(n * (hips ? 10000 : 1000));
      });
      if (!tracks.has(index)) tracks.set(index, []);
      tracks.get(index)[frame] = point;
    }
    const pose = {
      set(joint, x, y, z) {
        const i = joints.indexOf(joint);
        if (i < 0) throw Error('Unknown joint ' + joint);
        set(i, x, y, z);
      },
      moveHips(x, y, z) { set(joints.length, x, y, z); },
    };
    for (; frame <= frames; frame++) animate(pose, frame / frames * duration);
    if (!tracks.size) throw Error(name + ' sets no joints.');
    for (const [index, points] of tracks) {
      if (points.length !== frames + 1 || points.includes(undefined)) throw Error(name + ' must set the same joints at every sample.');
      // Keep the worst error until all interpolated samples are within .01 rad or one millimetre.
      const keys = [0];
      function simplify(a, b) {
        let worst = 10, split;
        for (let i = a + 1; i < b; i++) for (let axis = 0; axis < 3; axis++) {
          const diff = Math.abs(points[i][axis] - points[a][axis] - (points[b][axis] - points[a][axis]) * (i - a) / (b - a));
          if (diff > worst) { worst = diff; split = i; }
        }
        if (split) { simplify(a, split); simplify(split, b); }
        else keys.push(b);
      }
      simplify(0, frames);
      bytes.push(index, keys.length);
      for (const key of keys) {
        bytes.push(key);
        for (const value of points[key]) bytes.push(value & 255, (value >> 8) & 255);
      }
    }
    if (bytes.length > 4096) throw Error(name + ' uses ' + bytes.length + ' of 4096 bytes. Shorten the motion or simplify it.');
    clips.push({ slot, name: name.trim(), bytes });
  }
  new Function('emote', '"use strict";\n' + code)(emote);
  return JSON.stringify(clips);
}
