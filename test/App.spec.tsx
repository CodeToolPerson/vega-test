import React from 'react';
import {render} from '@testing-library/react-native';
import {App} from '../src/App';

jest.mock('@amazon-devices/react-native-kepler',() => ({
  TVFocusGuideView: ({children}: any) => children,
}));

jest.mock('@amazon-devices/react-native-w3cmedia',() => {
  return {
    KeplerVideoSurfaceView: 'KeplerVideoSurfaceView',
    KeplerCaptionsView: 'KeplerCaptionsView',
    VTTCue: jest.fn().mockImplementation((start,end,text) => ({start,end,text})),
    VideoPlayer: jest.fn().mockImplementation(() => ({
      initialize: jest.fn().mockResolvedValue(undefined),
      deinitialize: jest.fn().mockResolvedValue(undefined),
      setSurfaceHandle: jest.fn(),
      clearSurfaceHandle: jest.fn(),
      setCaptionViewHandle: jest.fn(),
      addTextTrack: jest.fn().mockReturnValue({
        addCue: jest.fn(),
        mode: 'hidden',
        label: '',
        language: '',
      }),
      textTracks: {length: 0},
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      play: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn(),
      load: jest.fn(),
      autoplay: false,
      src: '',
      currentTime: 0,
      duration: 0,
      seeking: false,
      seekable: {length: 0},
    })),
  };
});

describe('App',() => {
  it('renders mkv stream button',() => {
    const {getByText} = render(<App />);
    expect(getByText('MKV VOD')).toBeTruthy();
  });
});
