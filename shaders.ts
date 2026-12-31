// Vertex Shader - Simple full screen quad
export const vertexShader = `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Fragment Shader - Adapted from user's "BRZI ARZI" ShaderToy code
export const fragmentShader = `
uniform float uTime;
uniform vec2 uResolution;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform float uVolume;
uniform float uTheme;

varying vec2 vUv;

// Palette generation
vec3 palette( float t, int theme ) {
    vec3 a, b, c, d;
    if (theme == 0) {
        // Glitch Art (Neon Cyberpunk)
        a = vec3(0.5, 0.5, 0.5);
        b = vec3(0.5, 0.5, 0.5);
        c = vec3(1.0, 1.0, 1.0);
        d = vec3(0.263,0.416,0.557);
    } else if (theme == 1) {
        // Organic Fluid (Bioluminescent)
        a = vec3(0.2, 0.5, 0.8);
        b = vec3(0.2, 0.5, 0.5);
        c = vec3(1.0, 1.0, 1.0);
        d = vec3(0.0, 0.33, 0.67);
    } else {
        // Geometric Fractal (Monochromatic/Gold)
        a = vec3(0.8, 0.7, 0.3);
        b = vec3(0.4, 0.3, 0.1);
        c = vec3(1.0, 1.0, 1.0);
        d = vec3(0.0, 0.1, 0.2);
    }
    return a + b*cos( 6.28318*(c*t+d) );
}

// 2D Random
float random (in vec2 st) {
    return fract(sin(dot(st.xy, vec2(12.9898,78.233))) * 43758.5453123);
}

// 2D Noise
float noise (in vec2 st) {
    vec2 i = floor(st);
    vec2 f = fract(st);
    float a = random(i);
    float b = random(i + vec2(1.0, 0.0));
    float c = random(i + vec2(0.0, 1.0));
    float d = random(i + vec2(1.0, 1.0));
    vec2 u = f*f*(3.0-2.0*f);
    return mix(a, b, u.x) + (c - a)* u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
}

void main() {
    vec2 uv = (vUv * 2.0 - 1.0);
    uv.x *= uResolution.x / uResolution.y;
    vec2 uv0 = uv;
    vec3 finalColor = vec3(0.0);
    
    float time = uTime * (0.2 + uVolume * 0.05); 
    int theme = int(uTheme + 0.5);

    if (theme == 0) {
        // THEME 0: GLITCH ART FRACTAL
        float rot = sin(time * 0.5) + (uBass * 0.5);
        mat2 m = mat2(cos(rot), -sin(rot), sin(rot), cos(rot));
        uv = m * uv;

        for(float i = 0.0; i < 4.0; i++) {
            uv = abs(uv) - 0.5;
            uv = abs(uv) - 0.3;
            uv *= 1.2 + (uBass * 0.1); 
            
            float d = length(uv) * exp(-length(uv0));
            vec3 col = palette(length(uv0) + i*.4 + time*.4, 0);
            col += 0.5 * vec3(sin(time + i + uHigh), cos(time + i*0.5), sin(time - i));
            
            d = sin(d * 8.0 + time) / 8.0;
            d = abs(d);
            d = (0.02 + (uMid * 0.01)) / d; 
            d = pow(d, 1.2); 
            finalColor += col * d;
        }

        // Glitch effect
        float scanSpeed = 10.0 + (uHigh * 50.0);
        float scanline = sin(gl_FragCoord.y * 0.5 + uTime * scanSpeed);
        if(scanline > 0.95) {
            finalColor -= 0.5;
            if (uBass > 0.6) {
                finalColor.r += 0.2;
                finalColor.b -= 0.2;
            }
        }
    } else if (theme == 1) {
        // THEME 1: ORGANIC FLUID SIMULATION
        vec2 q = vec2(0.);
        q.x = noise(uv + time * 0.5);
        q.y = noise(uv + vec2(1.0) + time * 0.5);

        vec2 r = vec2(0.);
        r.x = noise(uv + 1.0*q + vec2(1.7,9.2)+ 0.15*time);
        r.y = noise(uv + 1.0*q + vec2(8.3,2.8)+ 0.126*time);
        
        // Audio reactive distortion
        r += uBass * 0.5 * sin(time * 2.0 + uv.yx * 5.0);

        float f = noise(uv + r * 2.0 + uMid);
        
        vec3 col = palette(f * 2.0 + uHigh, 1);
        col = mix(col, vec3(0.1, 0.6, 0.4), clamp(length(q), 0.0, 1.0));
        col = mix(col, vec3(0.0, 0.2, 0.8), clamp(length(r.x), 0.0, 1.0));
        
        // Pulse with volume
        finalColor = col * (f * f * f + 0.6 * f * f + 0.5 * f) * (1.0 + uVolume * 2.0);
        
    } else {
        // THEME 2: GEOMETRIC FRACTAL
        float a = time * 0.2 + uMid * 0.5;
        mat2 rot = mat2(cos(a), -sin(a), sin(a), cos(a));
        uv *= rot;
        
        float d = 0.0;
        for(int i = 0; i < 5; i++) {
            uv = fract(uv * (1.5 + uBass * 0.2)) - 0.5;
            float len = length(uv);
            d += exp(-len * 3.0);
        }
        
        vec3 col = palette(d * 0.2 + time, 2);
        
        // Geometric sharp edges
        float edge = step(0.4, fract(d * 5.0 - time * 2.0 + uHigh * 2.0));
        finalColor = col * edge * (1.0 + uVolume);
        
        // Add a central glow
        finalColor += vec3(1.0, 0.8, 0.2) * (0.1 / length(uv0)) * uBass;
    }

    // Noise/Grain
    float n = random(uv0.xy + uTime) * 0.05;
    finalColor += n;

    gl_FragColor = vec4(finalColor, 1.0);
}
`;
