import type { Hour } from "./day";
import type { Palette } from "./palette";

/* The page as a landscape: figures and a sun on the horizon, and the site's dot grid laid out as the ground. */

export interface View {
  hour: Hour;
  palette: Palette;
  width: number;
  height: number;
  /** Screen heights of the horizon and of the ground directly under the words. */
  horizon: number;
  shore: number;
  sun: { x: number; y: number; radius: number };
  time: number;
  /** How far the world has scrolled. */
  drift: number;
  /** Clears the ground back to plain paper where words are set on it. */
  calm: number;
  /** A landing, spreading through the dots. */
  pulse: { x: number; age: number; force: number };
}

const vertex = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
const fragment = `
precision highp float;
uniform vec2 size; uniform float scale, horizon, shore, time, drift, radius, pulseAge, pulseX, pulseForce, calm;
uniform vec3 ground, ink, brand, tint, light; uniform vec2 sun; uniform sampler2D far;
const float lens=.1;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float figure(vec2 p){return p.y<0.||p.y>horizon||p.x<0.||p.x>size.x?0.:texture2D(far,p/size).a;}
/* What the sun throws across the floor from the figures, leaning away from it. */
float shadow(vec2 p,float depth){
  return figure(vec2(mix(p.x,sun.x,clamp(depth*.42,0.,.6)),horizon-(p.y-horizon)*1.25))*exp(-depth*1.5);}
void main(){
  vec2 p=vec2(gl_FragCoord.x,size.y*scale-gl_FragCoord.y)/scale;
  vec3 c;
  if(p.y<horizon){
    /* The page itself, one flat sun, and the figures in ink */
    float up=(horizon-p.y)/horizon;
    c=mix(ground,light,.3*exp(-pow((p.x-sun.x)/(size.x*.4),2.))*pow(1.-up,3.));
    c=mix(c,light,smoothstep(.8,-.8,distance(p,sun)-radius));
    c=mix(c,ink,figure(p));
  }else{
    /* The site's dot grid laid flat and seen from standing height. The floor moves with the words at their depth. */
    float reach=size.y-horizon, depth=(p.y-horizon)/reach, rows=reach*.04;
    float at=1./(depth+lens), stand=1./((shore-horizon)/reach+lens);
    float slide=drift*stand*.04;
    vec2 floor_=vec2((p.x-size.x*.5)*at*.04+slide,at*rows);
    vec2 cell=floor(floor_)+.5;
    /* Each dot takes its size from the light at its centre: a halftone. */
    float cDepth=rows/cell.y-lens;
    vec2 centre=vec2((cell.x-slide)/(.04*cell.y/rows)+size.x*.5,horizon+cDepth*reach);
    float away=max(0.,centre.y-horizon);
    float shade=cDepth>0.?shadow(centre,cDepth):0.;
    float lit=exp(-pow((centre.x-sun.x)/(radius+40.+away*.5),2.))*exp(-cDepth*2.2);
    float ring=0.;
    if(pulseAge<2.){float d=length((centre-vec2(pulseX,shore))*vec2(1,2.6)),front=30.+pulseAge*420.;
      ring=exp(-pow((d-front)/46.,2.))*exp(-pulseAge*2.6)*pulseForce;}
    float swell=noise(cell*.16+vec2(time*.12,time*.2));
    float open=1.-calm*smoothstep(.16,.42,depth);
    float r=(.1+.09*swell+.3*shade+.24*ring)*mix(1.,.45,smoothstep(.5,1.,depth));
    /* Measured on the screen from the dot's own centre, so it lies flat without leaning. */
    float cAt=cell.y/rows;
    vec2 step_=vec2(cAt*.04,cAt*cAt*rows/reach);
    float soft=step_.y*.7;
    float dot_=smoothstep(r+soft,r-soft,length((p-centre)*step_))*open;
    /* Far off, dots are smaller than pixels: let them settle into an even tone. */
    float seen=smoothstep(.5,.2,step_.y);
    float far_=shadow(p,depth), haze=(far_*.62+.03)*open;
    c=mix(tint,ground,smoothstep(.0,mix(1.,.62,calm),depth));
    c=mix(c,mix(light,ground,.45),lit*.42*open);
    vec3 dye=mix(mix(tint,ink,.42+.5*mix(far_,shade,seen)),brand,clamp(ring*1.6,0.,1.));
    c=mix(c,dye,mix(haze,dot_*mix(.5,.85,clamp(shade+ring*.6,0.,1.)),seen));
  }
  c+=(hash(p+fract(time))-.5)*.01;
  gl_FragColor=vec4(c,1);
}`;

const css = ([r, g, b]: number[]) => `rgb(${r * 255} ${g * 255} ${b * 255})`;

export class Sky {
  readonly #gl: WebGLRenderingContext | null;
  #program?: WebGLProgram;
  #places = new Map<string, WebGLUniformLocation | null>();
  #farDrawn = "";
  /** Resolution of the scene. It steps down on a slow device; the words are drawn apart and stay sharp. */
  scale = Math.min(1.5, devicePixelRatio || 1);

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.#gl = canvas.getContext("webgl", { alpha: false, antialias: false });
    if (!this.#gl) return;
    this.#prepare();
    canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => { this.#farDrawn = ""; this.#prepare(); });
  }

  #prepare() {
    const gl = this.#gl!;
    const program = this.#program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.bindAttribLocation(program, 0, "p");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      /* The game is played on another canvas, so it carries on over the plain page. */
      console.error(`The scene could not be drawn: ${gl.getAttachedShaders(program)!.map((shader) => gl.getShaderInfoLog(shader)).join(" ")}`);
      gl.deleteProgram(program);
      this.#program = undefined;
      return;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.#places.clear();
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  }

  /** `farKey` changes whenever the year's picture does, so it is only sent to the graphics card then. */
  draw(view: View, far: HTMLCanvasElement, farKey: string) {
    const { canvas, scale } = this;
    const width = Math.round(view.width * scale), height = Math.round(view.height * scale);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    if (!this.#gl) return this.#plain(view, far);
    const gl = this.#gl;
    if (!this.#program || gl.isContextLost()) return;
    gl.viewport(0, 0, width, height);
    const place = (name: string) => {
      if (!this.#places.has(name)) this.#places.set(name, gl.getUniformLocation(this.#program!, name));
      return this.#places.get(name)!;
    };
    const { hour, sun, pulse, palette: { rgb } } = view;
    for (const [name, value] of Object.entries({
      scale, horizon: view.horizon, shore: view.shore, time: view.time % 1000, drift: view.drift, calm: view.calm,
      radius: sun.radius, pulseAge: pulse.age, pulseX: pulse.x, pulseForce: pulse.force,
    })) gl.uniform1f(place(name), value);
    for (const [name, value] of Object.entries({ ground: rgb.ground, ink: rgb.ink, brand: rgb.brand, tint: hour.floor, light: hour.light })) gl.uniform3fv(place(name), value);
    gl.uniform2f(place("size"), view.width, view.height);
    gl.uniform2f(place("sun"), sun.x, sun.y);
    gl.uniform1i(place("far"), 0);
    if (farKey !== this.#farDrawn) {
      this.#farDrawn = farKey;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, far);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Without WebGL: the same page, still. */
  #plain({ hour, palette, width, height, horizon, sun }: View, far: HTMLCanvasElement) {
    const c = this.canvas.getContext("2d")!;
    c.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    c.fillStyle = palette.css.ground;
    c.fillRect(0, 0, width, height);
    c.fillStyle = css(hour.light);
    c.beginPath(); c.arc(sun.x, sun.y, sun.radius, 0, 7); c.fill();
    c.drawImage(far, 0, 0, width, height);
    const field = c.createLinearGradient(0, horizon, 0, height);
    field.addColorStop(0, css(hour.floor));
    field.addColorStop(1, palette.css.ground);
    c.fillStyle = field;
    c.fillRect(0, horizon, width, height - horizon);
  }
}
