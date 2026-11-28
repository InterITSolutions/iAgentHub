declare module '*.css';
declare module '*?worker' {
  const W: new () => Worker;
  export default W;
}
