// Used verbatim in the visitor's worker and the host's child. The Rust
// rule outside both sandboxes checks every field and recomputes both costs.
(typeof self === 'undefined' ? globalThis : self).__mv_writer = (() => {
  'use strict';
  const MAX_SHAPES = 512;
  const MAX_VERTICES = 65535;
  const MAX_TRIANGLES = 32768;
  const finishes = ['matte', 'metal', 'glass', 'emissive', 'windows'];

  class MeshError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  class MeshBuilder {
    #records = [];
    #shapes = 0;
    #vertices = 0;
    #triangles = 0;
    #error;
    get shapes() { return this.#shapes; }
    get vertices() { return this.#vertices; }
    get triangles() { return this.#triangles; }

    _fail(code, reason) {
      this.#error ??= new MeshError(code, reason);
      throw this.#error;
    }

    #point(name, point, length = 3) {
      if (!Array.isArray(point) || point.length !== length) this._fail('argument', name + '(): expected a point with ' + length + ' coordinates');
      return point;
    }

    #write(kind, values, colour, finish, points = 0) {
      if (this.#error) throw this.#error;
      const name = ['box', 'beam', 'cylinder', 'ellipsoid', 'extrusion'][kind] + '(): ';
      const paint = finishes.indexOf(finish);
      if (paint < 0) this._fail('argument', name + 'unknown finish, choose ' + finishes.join(', '));
      if (!Number.isInteger(colour) || colour < 0 || colour > 0xffffff) this._fail('argument', name + 'colour must be a 24-bit number (0xRRGGBB)');
      const record = [kind, paint, colour >> 16, colour >> 8 & 255, colour & 255, points];
      const v = values.map(value => {
        if (!Number.isFinite(value)) this._fail('not-finite', name + 'each coordinate and dimension must be a finite number');
        const n = Math.round(value * 256);
        if (n < -32768 || n > 32767) this._fail('argument', name + 'dimension out of range');
        record.push(n & 255, n >> 8 & 255);
        return n;
      });
      const cone = kind === 2 && (!v[6] || !v[7]);
      const triangles = [12, 12, cone ? 32 : 64, 288, 4 * points - 4][kind];
      const vertices = [24, 24, cone ? 67 : 100, 187, 3 * triangles][kind];
      if (this.#shapes === MAX_SHAPES) this._fail('shapes', name + 'an outside has at most 512 shapes');
      if (this.#vertices + vertices > MAX_VERTICES) this._fail('vertices', name + 'an outside has at most 65535 vertices');
      if (this.#triangles + triangles > MAX_TRIANGLES) this._fail('triangles', name + 'an outside has at most 32768 triangles');
      this.#vertices += vertices;
      this.#triangles += triangles;
      this.#shapes++;
      this.#records.push(...record);
      return this;
    }

    box(x, y, z, width, height, depth, colour = 0xffffff, finish = 'matte') {
      return this.#write(0, [x,y,z,width,height,depth], colour, finish);
    }
    beam(a, b, width, depth, colour = 0xffffff, finish = 'matte') {
      return this.#write(1, [...this.#point('beam',a), ...this.#point('beam',b), width, depth], colour, finish);
    }
    cylinder(a, b, baseRadius, topRadius, colour = 0xffffff, finish = 'matte') {
      return this.#write(2, [...this.#point('cylinder',a), ...this.#point('cylinder',b), baseRadius, topRadius], colour, finish);
    }
    ellipsoid(center, radii, colour = 0xffffff, finish = 'matte') {
      return this.#write(3, [...this.#point('ellipsoid',center), ...this.#point('ellipsoid',radii)], colour, finish);
    }
    extrusion(profile, bottom, top, colour = 0xffffff, finish = 'matte') {
      if (!Array.isArray(profile) || profile.length < 3 || profile.length > 16) this._fail('argument', 'extrusion(): expected 3 to 16 convex XZ points');
      const values = [bottom,top];
      for (const point of profile) values.push(...this.#point('extrusion',point,2));
      return this.#write(4, values, colour, finish, profile.length);
    }
    finish() {
      if (this.#error) throw this.#error;
      return { vertices:this.#vertices, triangles:this.#triangles, buffer:Uint8Array.from(this.#records).buffer };
    }
  }
  return { MeshBuilder, MeshError };
})();
