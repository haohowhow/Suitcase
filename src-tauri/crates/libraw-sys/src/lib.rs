use std::ffi::{c_int, c_uchar, c_ushort, c_void};

#[repr(C)]
pub struct LibRawProcessedImage {
    pub image_type: c_int,
    pub height: c_ushort,
    pub width: c_ushort,
    pub colors: c_ushort,
    pub bits: c_ushort,
    pub data_size: u32,
    pub data: [c_uchar; 1],
}

unsafe extern "C" {
    pub fn libraw_init(flags: c_int) -> *mut c_void;
    pub fn libraw_close(data: *mut c_void);
    pub fn libraw_open_buffer(data: *mut c_void, buffer: *const c_void, size: usize) -> c_int;
    pub fn libraw_unpack(data: *mut c_void) -> c_int;
    pub fn libraw_unpack_thumb(data: *mut c_void) -> c_int;
    pub fn libraw_dcraw_process(data: *mut c_void) -> c_int;
    pub fn libraw_dcraw_make_mem_thumb(
        data: *mut c_void,
        error_code: *mut c_int,
    ) -> *mut LibRawProcessedImage;
    pub fn libraw_dcraw_make_mem_image(
        data: *mut c_void,
        error_code: *mut c_int,
    ) -> *mut LibRawProcessedImage;
    pub fn libraw_dcraw_clear_mem(image: *mut LibRawProcessedImage);
    pub fn libraw_set_half_size(data: *mut c_void, value: c_int);
    pub fn libraw_set_use_camera_wb(data: *mut c_void, value: c_int);
    pub fn libraw_set_demosaic(data: *mut c_void, value: c_int);
    pub fn libraw_set_output_bps(data: *mut c_void, value: c_int);
    pub fn libraw_set_output_color(data: *mut c_void, value: c_int);
}
